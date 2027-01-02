export type CodeLanguage = 'shell' | 'json' | 'yaml' | 'python' | 'javascript' | 'text';

const SHELL_EXT_RE = /\.(sh|bash|zsh|ksh|fish|ash|dash)$/i;
const SHELL_SHEBANG_RE = /^#!.*\b(sh|bash|zsh|ksh|fish|ash|dash)\b/;

export function detectCodeLanguage(filename: string, content = ''): CodeLanguage {
  const name = filename.trim().toLowerCase();
  if (SHELL_EXT_RE.test(name)) return 'shell';
  if (name.endsWith('.json') || name.endsWith('.jsonc')) return 'json';
  if (name.endsWith('.yaml') || name.endsWith('.yml')) return 'yaml';
  if (name.endsWith('.py')) return 'python';
  if (/\.(js|mjs|cjs|ts|mts|cts|jsx|tsx)$/.test(name)) return 'javascript';

  const firstLine = content.split('\n', 1)[0] ?? '';
  if (SHELL_SHEBANG_RE.test(firstLine)) return 'shell';
  if (/^#!.*\bpython3?\b/.test(firstLine)) return 'python';
  if (/^#!.*\b(node|deno|bun)\b/.test(firstLine)) return 'javascript';

  return 'text';
}

export function getLanguageLabel(lang: CodeLanguage, filename = ''): string {
  switch (lang) {
    case 'shell': {
      const lower = filename.toLowerCase();
      if (lower.endsWith('.bash')) return 'Bash';
      if (lower.endsWith('.zsh')) return 'Zsh';
      if (lower.endsWith('.fish')) return 'Fish';
      return 'Shell';
    }
    case 'json':
      return 'JSON';
    case 'yaml':
      return 'YAML';
    case 'python':
      return 'Python';
    case 'javascript':
      return /\.(ts|mts|cts|tsx)$/i.test(filename) ? 'TypeScript' : 'JavaScript';
    default:
      return 'Text';
  }
}
