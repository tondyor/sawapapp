import React, { useEffect, useState, useRef, useCallback } from "react";
import { IconPlus, IconChevron, Background } from "./components/icons.jsx";
import AgentSheet from "./components/AgentSheet.jsx";
import Chat from "./components/Chat.jsx";
import { initTelegram, callEndpoint, haptic, isTelegram } from "./lib/tg.js";
import { logEvent } from "./lib/events.js";
import {
  fetchAgents,
  fetchHistory,
  fetchConversations,
  deleteConversation,
  forkConversation,
  editMessage as editMsg,
  startConversation,
  getTurnEvents,
  errorText,
} from "./lib/api.js";
import Drawer from "./components/Drawer.jsx";
import Intro from "./components/Intro.jsx";
import { eventsFromMeta } from "./lib/trace.js";
import {
  startTurn as apiStartTurn,
  regenerateFrom as apiRegenerateFrom,
  sweepTurns as apiSweepTurns,
  stopTurn as apiStopTurn,
} from "./lib/api.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function newTurnId() {
  return (
    "t-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 10)
  );
}
export default function App() {
  const [agents, setAgents] = useState([]);
  const [agentId, setAgentId] = useState("chat");
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  // Ход хранится по чату: параллельные диалоги не делят состояние.
  // Продвижение идёт на сервере (sweepTurns), а не в UI открытого чата.
  const [turnMap, setTurnMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [conversations, setConversations] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editContent, setEditContent] = useState("");
  const [introDone, setIntroDone] = useState(false);
  const [introExit, setIntroExit] = useState(false);
  const lastSent = useRef(null);
  const turnMapRef = useRef({});
  const convIdRef = useRef(null);
  const agentIdRef = useRef(agentId);
  const evAfterRef = useRef({});
  useEffect(() => {
    initTelegram();
    logEvent("app_opened");
    if (!isTelegram()) {
      setNotice(
        "Открой этот экран через Telegram — приложение работает внутри бота SAWAP.",
      );
    }
    (async () => {
      try {
        const list = await fetchAgents();
        setAgents(list);
        try {
          const hist = await fetchHistory(null, null);
          setAgentId(hist.agentId || "chat");
        } catch (_) {}
      } catch (e) {
        setError(errorText(e));
      } finally {
        setLoading(false);
      }
    })();
    refreshConversations();
  }, []);
  const refreshConversations = useCallback(async () => {
    try {
      const res = await fetchConversations();
      setConversations(res.conversations ?? []);
    } catch (_) {}
  }, []);
  const updateTurnMap = useCallback((fn) => {
    setTurnMap((prev) => {
      const next = fn(prev);
      turnMapRef.current = next;
      return next;
    });
  }, []);
  const handleIntroExit = useCallback(() => {
    setAgentId("chat");
    setMessages([]);
    setConversationId(null);
    setError(null);
    lastSent.current = null;
    updateTurnMap((m) => {
      const next = { ...m };
      delete next.new;
      return next;
    });
    setIntroExit(true);
  }, [updateTurnMap]);
  const agent = agents.find((a) => a.id === agentId) || agents[0];
  useEffect(() => {
    convIdRef.current = conversationId;
  }, [conversationId]);
  useEffect(() => {
    agentIdRef.current = agentId;
  }, [agentId]);
  // Один фоновый цикл на все чаты: сервер продвигает ВСЕ ходы пользователя,
  // UI только показывает трассу открытого чата и забирает готовые ответы.
  useEffect(() => {
    let alive = true;
    (async () => {
      while (alive) {
        try {
          const res = await apiSweepTurns();
          if (!alive) break;
          const list = Array.isArray(res?.turns) ? res.turns : [];
          for (const t of list) {
            const cidKey = String(t.conversationId);
            const current = turnMapRef.current[cidKey];
            if (
              t.status === "done" ||
              t.status === "error" ||
              t.status === "stopped"
            ) {
              updateTurnMap((m) => {
                const next = { ...m };
                delete next[cidKey];
                return next;
              });
              if (String(convIdRef.current) === cidKey) {
                if (t.message?.id) {
                  setMessages((prev) =>
                    prev.some((x) => String(x.id) === String(t.message.id))
                      ? prev
                      : [
                          ...prev,
                          {
                            id: t.message.id,
                            role: "assistant",
                            content: t.message.content,
                            agentId:
                              t.message.meta?.agentId ?? agentIdRef.current,
                            meta: t.message.meta ?? null,
                          },
                        ],
                  );
                }
                if (t.status === "error")
                  setError(t.error ?? "Ход завершился ошибкой");
              }
              refreshConversations();
            } else if (String(convIdRef.current) === cidKey && !current) {
              // Ход из прошлой сессии — подхватываем в открытом чате.
              updateTurnMap((m) => ({
                ...m,
                [cidKey]: {
                  turnId: t.turnId,
                  status: t.status,
                  events: [],
                  startedAt: Date.now(),
                },
              }));
            } else if (current) {
              updateTurnMap((m) => ({
                ...m,
                [cidKey]: { ...current, status: t.status },
              }));
            }
          }
          const openKey = String(convIdRef.current ?? "new");
          const openTurn = turnMapRef.current[openKey];
          if (openTurn?.turnId) {
            const after = evAfterRef.current[openTurn.turnId] ?? 0;
            const ev = await getTurnEvents(openTurn.turnId, after);
            if (alive && ev?.events?.length) {
              evAfterRef.current[openTurn.turnId] = ev.lastId ?? after;
              updateTurnMap((m) => {
                const e = m[openKey];
                if (!e || e.turnId !== openTurn.turnId) return m;
                return {
                  ...m,
                  [openKey]: { ...e, events: [...e.events, ...ev.events] },
                };
              });
            }
          }
        } catch (_) {}
        if (alive) await sleep(1500);
      }
    })();
    return () => {
      alive = false;
    };
  }, [updateTurnMap, refreshConversations]);
  const handleSend = useCallback(
    async (text, attachment = null, fileObj = null) => {
      const key = String(conversationId ?? "new");
      if (turnMapRef.current[key]) return; // этот чат уже считает
      lastSent.current = { text, agentId, conversationId, attachment, fileObj };
      const localAtt = attachment
        ? [attachment]
        : fileObj
          ? [
              {
                fileId: `local-${Date.now()}`,
                name: fileObj.name,
                mime: fileObj.type,
                size: fileObj.size,
                localUrl: URL.createObjectURL(fileObj),
              },
            ]
          : null;
      setMessages((prev) => [
        ...prev,
        {
          id: `tmp-${Date.now()}`,
          role: "user",
          content: text || (localAtt ? localAtt[0].name : ""),
          attachments: localAtt,
        },
      ]);
      setError(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "starting",
          events: [],
          startedAt: Date.now(),
        },
      }));
      let turnId = null;
      try {
        const st = await apiStartTurn({
          text,
          agentId,
          conversationId,
          attachmentIds: attachment ? [attachment.fileId] : void 0,
        });
        turnId = st.turnId;
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "starting",
            events: [],
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          return {
            ...next,
            [String(st.conversationId)]: {
              ...e,
              turnId,
              status: st.status ?? "planning",
            },
          };
        });
        setConversationId(st.conversationId ?? conversationId);
        setMessages((prev) =>
          prev.map((m) =>
            String(m.id).startsWith("tmp-") ? { ...m, id: `u-${turnId}` } : m,
          ),
        );
      } catch (e) {
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        setError(errorText(e));
        setMessages((prev) =>
          prev.filter((m) => !String(m.id).startsWith("tmp-")),
        );
      }
    },
    [agentId, conversationId, updateTurnMap],
  );
  const handleStopTurn = useCallback(async () => {
    const key = String(convIdRef.current ?? "new");
    const tid = turnMapRef.current[key]?.turnId;
    if (!tid) return;
    try {
      await apiStopTurn(tid);
      updateTurnMap((m) => {
        const next = { ...m };
        delete next[key];
        return next;
      });
      const cid = convIdRef.current;
      if (cid) {
        const hist = await fetchHistory(null, cid);
        setMessages(hist.messages ?? []);
      }
    } catch (e) {
      setNotice(errorText(e));
    }
  }, [updateTurnMap]);
  const handleRetry = useCallback(() => {
    if (lastSent.current) {
      const {
        text,
        attachment,
        fileObj,
        agentId: a,
        conversationId: c,
      } = lastSent.current;
      handleSend(text, attachment ?? null, fileObj ?? null, {
        agentId: a,
        conversationId: c,
      });
    } else {
      setError(null);
    }
  }, [handleSend]);
  const handleSelectAgent = useCallback(
    (a) => {
      setSheetOpen(false);
      if (a.id === agentId) return;
      setAgentId(a.id);
      setError(null);
      lastSent.current = null;
    },
    [agentId],
  );
  const handleNewChat = useCallback(() => {
    haptic();
    setMessages([]);
    setError(null);
    lastSent.current = null;
    setConversationId(null);
    // Фоновые ходы других чатов НЕ трогаем: они идут параллельно.
    updateTurnMap((m) => {
      const next = { ...m };
      delete next.new;
      return next;
    });
  }, [updateTurnMap]);
  const handleOpenConversation = useCallback(
    async (id) => {
      setDrawerOpen(false);
      setError(null);
      try {
        const hist = await fetchHistory(null, id);
        setConversationId(hist.conversationId ?? id);
        setAgentId(hist.agentId || agentId);
        setMessages(hist.messages ?? []);
      } catch (e) {
        setNotice(errorText(e));
      }
    },
    [agentId],
  );
  const handleDeleteConversation = useCallback(
    async (id) => {
      if (!confirm("Удалить этот диалог?")) return;
      try {
        await deleteConversation(id);
        setConversations((prev) => prev.filter((c) => c.id !== id));
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[String(id)];
          return next;
        });
        if (conversationId === id) {
          setConversationId(null);
          setMessages([]);
          setError(null);
          lastSent.current = null;
        }
      } catch (e) {
        setNotice(errorText(e));
      }
    },
    [conversationId, updateTurnMap],
  );
  const handleForkConversation = useCallback(
    async (id) => {
      try {
        const res = await forkConversation(id);
        setDrawerOpen(false);
        const hist = await fetchHistory(null, res.conversationId);
        setConversationId(hist.conversationId ?? res.conversationId);
        setAgentId(hist.agentId || agentId);
        setMessages(hist.messages ?? []);
        refreshConversations();
      } catch (e) {
        setNotice(errorText(e));
      }
    },
    [agentId, refreshConversations],
  );
  const ensureConversationForUpload = useCallback(async () => {
    if (conversationId) return conversationId;
    const res = await startConversation(agentId);
    setConversationId(res.conversationId ?? null);
    refreshConversations();
    return res.conversationId ?? null;
  }, [conversationId, agentId, refreshConversations]);
  const handleEditSave = useCallback(
    async (messageId, content) => {
      const key = String(conversationId ?? "new");
      if (turnMapRef.current[key]) return;
      setError(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "starting",
          events: [],
          startedAt: Date.now(),
        },
      }));
      try {
        const res = await editMsg({ messageId, content, turnId: newTurnId() });
        const cid = String(res.conversationId ?? conversationId);
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "starting",
            events: [],
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          if (res.turnId)
            next[cid] = { ...e, turnId: res.turnId, status: "planning" };
          return next;
        });
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, content } : m)),
        );
        setEditingId(null);
        setEditContent("");
        refreshConversations();
      } catch (e) {
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        setError(errorText(e));
      }
    },
    [conversationId, updateTurnMap, refreshConversations],
  );
  const handleForkMessage = useCallback(
    async (messageId) => {
      if (!conversationId) return;
      try {
        const res = await forkConversation(conversationId, messageId);
        const hist = await fetchHistory(null, res.conversationId);
        setConversationId(hist.conversationId ?? res.conversationId);
        setAgentId(hist.agentId || agentId);
        setMessages(hist.messages ?? []);
        refreshConversations();
      } catch (e) {
        setNotice(errorText(e));
      }
    },
    [conversationId, agentId, refreshConversations],
  );
  const handleRegenerate = useCallback(
    async (messageId) => {
      const key = String(conversationId ?? "new");
      if (!conversationId || turnMapRef.current[key]) return;
      setError(null);
      updateTurnMap((m) => ({
        ...m,
        [key]: {
          turnId: null,
          status: "starting",
          events: [],
          startedAt: Date.now(),
        },
      }));
      try {
        const st = await apiRegenerateFrom({
          conversationId,
          messageId,
          agentId,
        });
        const cid = String(st.conversationId ?? conversationId);
        updateTurnMap((m) => {
          const e = m[key] ?? {
            turnId: null,
            status: "starting",
            events: [],
            startedAt: Date.now(),
          };
          const next = { ...m };
          delete next[key];
          if (st.turnId)
            next[cid] = { ...e, turnId: st.turnId, status: "planning" };
          return next;
        });
        setConversationId(st.conversationId ?? conversationId);
        setMessages((prev) => {
          const cut = prev.findIndex((m) => String(m.id) === String(messageId));
          return cut >= 0 ? prev.slice(0, cut + 1) : prev;
        });
        refreshConversations();
      } catch (e) {
        updateTurnMap((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        setError(errorText(e));
      }
    },
    [conversationId, agentId, updateTurnMap, refreshConversations],
  );
  const openTurn = turnMap[conversationId ?? "new"] ?? null;
  return (
    <div className="app" style={{ "--accent": agent?.color ?? "#7C8CF8" }}>
      <Background />
      <>
        <header className="header">
          <button
            className="icon-btn"
            onClick={() => {
              haptic();
              setDrawerOpen(true);
            }}
            aria-label="История чатов"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M3 6h18M3 12h18M3 18h18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <button
            className="icon-btn"
            onClick={handleNewChat}
            aria-label="Новый диалог"
          >
            <IconPlus size={18} />
          </button>
        </header>

        {notice && <div className="notice">{notice}</div>}

        {loading ? (
          <div className="loader">Загрузка…</div>
        ) : (
          <Chat
            key={introExit ? "chat-ready" : "chat-loading"}
            agents={agents}
            agentId={agentId}
            conversationId={conversationId}
            messages={messages}
            sending={Boolean(openTurn)}
            error={error}
            onSend={handleSend}
            onRetry={handleRetry}
            editingId={editingId}
            editContent={editContent}
            onEditChange={setEditContent}
            onEditSave={handleEditSave}
            onEditCancel={() => {
              setEditingId(null);
              setEditContent("");
            }}
            onCopy={(t) => {
              navigator.clipboard.writeText(t).then(() => {
                haptic();
                setNotice("Скопировано");
                setTimeout(() => setNotice(null), 1200);
              });
            }}
            onEditMessage={setEditingId}
            onForkMessage={handleForkMessage}
            onRegenerate={handleRegenerate}
            agentName={agent?.name ?? "Агент"}
            onSelectAgent={() => {
              haptic();
              setSheetOpen(true);
            }}
            onNotice={setNotice}
            liveTurn={openTurn}
            onEnsureConversation={ensureConversationForUpload}
            onStopTurn={handleStopTurn}
          />
        )}

        <AgentSheet
          open={sheetOpen}
          agents={agents}
          currentId={agentId}
          onSelect={handleSelectAgent}
          onClose={() => setSheetOpen(false)}
        />

        <Drawer
          open={drawerOpen}
          conversations={conversations}
          currentId={conversationId}
          onOpen={handleOpenConversation}
          onDelete={handleDeleteConversation}
          onFork={handleForkConversation}
          onNewChat={handleNewChat}
          onClose={() => setDrawerOpen(false)}
        />

        {!introDone && (
          <Intro onDone={() => setIntroDone(true)} onExit={handleIntroExit} />
        )}
      </>
    </div>
  );
}
