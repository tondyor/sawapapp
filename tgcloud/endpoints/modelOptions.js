import { getModelOptions } from "../lib/nvidia.js";

// Список моделей и уровней рассуждений для значка «S» в Mini App.
// Статические данные без секретов — доступны любому авторизованному
// пользователю (initData проверяется платформой до вызова эндпоинта).
export default async function () {
  return getModelOptions();
}
