import ElementPlus from 'element-plus';
// oxlint-disable-next-line import/no-unassigned-import
import 'element-plus/dist/index.css';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import router from './router';
// oxlint-disable-next-line import/no-unassigned-import
import './styles/main.css';

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(ElementPlus, { locale: zhCn });
app.mount('#app');
