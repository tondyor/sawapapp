// Политика открытия чата (Этап 4): история применяется всегда, фоновый
// опрос её не блокирует и его сбой не роняет открытие. Синхронизацию хода
// продолжает фоновый цикл sweepTurns, а финалы, пришедшие во время
// открытия, восстанавливаются поверх снимка истории (mergeFinalIntoHistory).

export async function openConversationHistory({ conversationId, fetchHistory, isStale, onApply, onError }) {
  try {
    const hist = await fetchHistory(Number(conversationId));
    if (isStale()) return { applied: false };
    onApply(hist);
    return { applied: true };
  } catch (e) {
    if (isStale()) return { applied: false };
    onError(e);
    return { applied: false, error: e };
  }
}

// Инвариант: неудачный фоновый опрос не отменяет применение истории.
export function resolveOpenSync({ synced = false } = {}) {
  return { applyHistory: true, synced: Boolean(synced) };
}

// Свежие финалы ходов (turnId → сообщение): если снимок истории был получен
// раньше, чем ход финализировался, финал примешивается обратно — иначе
// ответ исчез бы из ленты до перезагрузки.
export function mergeFinalIntoHistory(messages, finals, conversationId) {
  const list = [...(messages ?? [])];
  if (!finals?.size) return list;
  const known = new Set(list.map(m => String(m.id)));
  for (const [turnId, message] of finals) {
    if (!message || known.has(String(message.id))) continue;
    if (conversationId != null && String(message.conversationId ?? "") !== String(conversationId)) continue;
    list.push({ ...message });
  }
  return list;
}
