<template>
  <div class="cm-editor-wrapper">
    <div ref="editorContainerRef" class="cm-editor-mount" />
    <div class="cm-statusbar">
      <span class="cm-status-item">行 {{ cursorLine }}, 列 {{ cursorCol }}</span>
      <div class="cm-status-right">
        <span class="cm-status-item">2 空格</span>
        <span class="cm-status-item">UTF-8</span>
        <span class="cm-status-lang">{{ languageLabel }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { StreamLanguage, indentUnit } from '@codemirror/language';
import { shell } from '@codemirror/legacy-modes/mode/shell';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, placeholder as cmPlaceholder } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  type CodeLanguage,
  detectCodeLanguage,
  getLanguageLabel,
} from '@/utils/highlight';

const props = withDefaults(
  defineProps<{
    modelValue: string;
    filename?: string;
    language?: CodeLanguage;
    placeholder?: string;
    readonly?: boolean;
  }>(),
  {
    filename: '',
    language: undefined,
    placeholder: '',
    readonly: false,
  },
);

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void;
}>();

const editorContainerRef = ref<HTMLDivElement | null>(null);
const cursorLine = ref(1);
const cursorCol = ref(1);

const resolvedLanguage = computed<CodeLanguage>(
  () => props.language ?? detectCodeLanguage(props.filename, props.modelValue),
);

const languageLabel = computed(() => getLanguageLabel(resolvedLanguage.value, props.filename));

const languageCompartment = new Compartment();
const placeholderCompartment = new Compartment();
const readOnlyCompartment = new Compartment();

let editorView: EditorView | null = null;
let syncingFromProp = false;

const zincDarkTheme = EditorView.theme(
  {
    '&': {
      height: '492px',
      fontSize: '13px',
      backgroundColor: '#18181b',
      color: '#e4e4e7',
    },
    '&.cm-focused': {
      outline: 'none',
    },
    '.cm-scroller': {
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      lineHeight: '1.6',
      overflow: 'auto',
    },
    '.cm-content': {
      padding: '12px 0',
      caretColor: '#f4f4f5',
    },
    '.cm-gutters': {
      backgroundColor: '#141417',
      color: '#52525b',
      borderRight: '1px solid #27272a',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.05)',
      color: '#d4d4d8',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.04)',
    },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(96, 165, 250, 0.28) !important',
    },
    '.cm-placeholder': {
      color: '#52525b',
    },
    '.cm-panels': {
      backgroundColor: '#141417',
      color: '#e4e4e7',
      borderTop: '1px solid #27272a',
    },
    '.cm-textfield': {
      backgroundColor: '#27272a',
      color: '#f4f4f5',
      border: '1px solid #3f3f46',
      borderRadius: '4px',
    },
    '.cm-button': {
      backgroundImage: 'none',
      backgroundColor: '#27272a',
      color: '#e4e4e7',
      border: '1px solid #3f3f46',
      borderRadius: '4px',
    },
  },
  { dark: true },
);

function getLanguageExtension(lang: CodeLanguage, filename: string): Extension {
  switch (lang) {
    case 'shell':
      return StreamLanguage.define(shell);
    case 'json':
      return json();
    case 'yaml':
      return yaml();
    case 'python':
      return python();
    case 'javascript': {
      const isTs = /\.(ts|mts|cts|tsx)$/i.test(filename);
      const isJsx = /\.(jsx|tsx)$/i.test(filename);
      return javascript({ typescript: isTs, jsx: isJsx });
    }
    default:
      return [];
  }
}

function updateCursorFromState(state: EditorState) {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  cursorLine.value = line.number;
  cursorCol.value = head - line.from + 1;
}

onMounted(() => {
  if (!editorContainerRef.value) return;

  const startState = EditorState.create({
    doc: props.modelValue ?? '',
    extensions: [
      basicSetup,
      oneDark,
      zincDarkTheme,
      indentUnit.of('  '),
      EditorState.tabSize.of(2),
      languageCompartment.of(getLanguageExtension(resolvedLanguage.value, props.filename)),
      placeholderCompartment.of(props.placeholder ? cmPlaceholder(props.placeholder) : []),
      readOnlyCompartment.of(EditorState.readOnly.of(props.readonly)),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet || update.docChanged) {
          updateCursorFromState(update.state);
        }
        if (update.docChanged && !syncingFromProp) {
          emit('update:modelValue', update.state.doc.toString());
        }
      }),
    ],
  });

  editorView = new EditorView({
    state: startState,
    parent: editorContainerRef.value,
  });

  updateCursorFromState(editorView.state);
});

watch(
  () => props.modelValue,
  (nextValue) => {
    if (!editorView) return;
    const current = editorView.state.doc.toString();
    if (nextValue === current) return;

    syncingFromProp = true;
    editorView.dispatch({
      changes: { from: 0, to: current.length, insert: nextValue ?? '' },
    });
    syncingFromProp = false;
    updateCursorFromState(editorView.state);
  },
);

watch([resolvedLanguage, () => props.filename], ([lang, filename]) => {
  if (!editorView) return;
  editorView.dispatch({
    effects: languageCompartment.reconfigure(getLanguageExtension(lang, filename)),
  });
});

watch(
  () => props.placeholder,
  (next) => {
    if (!editorView) return;
    editorView.dispatch({
      effects: placeholderCompartment.reconfigure(next ? cmPlaceholder(next) : []),
    });
  },
);

watch(
  () => props.readonly,
  (next) => {
    if (!editorView) return;
    editorView.dispatch({
      effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(next)),
    });
  },
);

onBeforeUnmount(() => {
  editorView?.destroy();
  editorView = null;
});
</script>

<style scoped>
.cm-editor-wrapper {
  display: flex;
  flex-direction: column;
  width: 100%;
  background: #18181b;
  overflow: hidden;
}

.cm-editor-mount {
  width: 100%;
  min-height: 360px;
}

.cm-statusbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 12px;
  background: #141417;
  border-top: 1px solid #27272a;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: #71717a;
  user-select: none;
}

.cm-status-right {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.cm-status-lang {
  color: #a1a1aa;
  font-weight: 500;
}
</style>
