// Этап 5: разделение повторов. Потерянный сетевой запрос (таймаут/сбой
// после ретраев) остаётся в ленте как «Не отправлено» с кнопкой Повторить —
// повтор шлёт тот же requestId, и сервер отвечает идемпотентно
// (uidx_jobs_owner_request). Сознательная повторная генерация — отдельный
// путь («Ещё раз» у ответа → regenerate с новым ходом).
export function markFailedSend(messages, tmpId, reason) {
  return (messages ?? [])
    .filter(
      m =>
        !(
          m.meta?.failed &&
          String(m.id) !== String(tmpId) &&
          String(m.id).startsWith("tmp-")
        ),
    )
    .map(m =>
      String(m.id) === String(tmpId)
        ? { ...m, meta: { ...(m.meta ?? {}), failed: true, failReason: String(reason ?? "") } }
        : m,
    );
}
