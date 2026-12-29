// Один и тот же исходник вызывается в локальных тестах и отправляется
// телефоном как endpoints/jobIngest в manage/run.
export { default as ingestJobEvents } from "./jobIngestStandalone.js";
