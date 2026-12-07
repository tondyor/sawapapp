import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localApiPlugin } from './scripts/local-api.mjs';

// localApiPlugin работает только в `vite preview` (localhost): он даёт
// настоящий /api/* от имени @Aispin, выполняя деплойные эндпоинты в облаке.
// В build и на проде плагина нет (apply: "serve"), продовый /api обслуживает
// сама платформа.
export default defineConfig({
  plugins: [react(), localApiPlugin()],
  build: { target: 'es2020' },
});
