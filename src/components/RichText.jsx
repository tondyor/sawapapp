import React, { useMemo } from "react";
import { markdownToHtml } from "../lib/format.js";
import { splitDiagramBlocks, renderDiagramPart } from "../diagrams/index.js";

// Блок диаграммы: renderDiagram → SVG; ошибка рендера → человеческая плашка.
export function DiagramBlock({ part }) {
  const data = useMemo(() => renderDiagramPart(part), [part]);
  if (!data) return null;
  if (data.error) {
    return (
      <div className="diagram-error" role="note">
        <span className="diagram-error-ico" aria-hidden="true">
          !
        </span>
        <span className="diagram-error-text">
          Не удалось отобразить диаграмму: {data.error}
        </span>
      </div>
    );
  }
  return (
    <div className="diagram-frame" aria-label={part?.spec?.title || "Диаграмма"}>
      <div
        className="diagram-svg"
        dangerouslySetInnerHTML={{ __html: data.svg }}
      />
    </div>
  );
}

// Текст сообщения: markdown-куски и диаграммы в исходном порядке.
export function RichText({ text, className = "md" }) {
  const parts = useMemo(() => splitDiagramBlocks(text), [text]);
  return (
    <div className={className}>
      {parts.map((p, i) =>
        p.kind === "md" ? (
          <div
            key={`md-${i}`}
            dangerouslySetInnerHTML={{ __html: markdownToHtml(p.content) }}
          />
        ) : (
          <DiagramBlock key={`d-${i}`} part={p} />
        ),
      )}
    </div>
  );
}

// Плоский текст для копирования: диаграммы заменяем маркером.
export function plainTextFrom(text) {
  const parts = splitDiagramBlocks(text);
  return parts
    .map((p) =>
      p.kind === "md"
        ? p.content
        : "[диаграмма: " + String(p.spec?.title ?? p.spec?.type ?? "") + "]",
    )
    .join("")
    .trim();
}
