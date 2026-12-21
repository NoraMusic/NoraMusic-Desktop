import React from 'react';

type Alignment = 'left' | 'center' | 'right';

const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_RE = /^\s*```([\w+-]*)\s*$/;
const UL_RE = /^(\s*)(?:[-*+•])\s+(.+)$/;
const OL_RE = /^(\s*)(\d+)[.)]\s+(.+)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseTableAlignments(line: string): Alignment[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const sep = lines[index + 1];
  if (!header.includes('|') || !TABLE_SEP_RE.test(sep)) return false;
  return splitTableRow(header).length >= 2;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index];
  if (!line.trim()) return true;
  if (FENCE_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (UL_RE.test(line)) return true;
  if (OL_RE.test(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function isSafeHref(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function renderInlineMarkdown(text: string, keyPrefix = 'in'): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe =
    /(`[^`\n]+`)|(\*\*\*[^*\n]+?\*\*\*)|(\*\*[^*\n]+?\*\*)|(~~[^~\n]+?~~)|(\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\))|(\*(?!\s)[^*\n]+?(?<!\s)\*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const key = `${keyPrefix}-${partIdx++}`;
    if (match[1]) {
      nodes.push(
        <code key={key} className="ai-md-code">
          {match[1].slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      nodes.push(
        <strong key={key}>
          <em>{renderInlineMarkdown(match[2].slice(3, -3), key)}</em>
        </strong>,
      );
    } else if (match[3]) {
      nodes.push(<strong key={key}>{renderInlineMarkdown(match[3].slice(2, -2), key)}</strong>);
    } else if (match[4]) {
      nodes.push(<del key={key}>{renderInlineMarkdown(match[4].slice(2, -2), key)}</del>);
    } else if (match[5] && match[6] && match[7]) {
      const href = match[7];
      if (isSafeHref(href)) {
        nodes.push(
          <a key={key} className="ai-md-link" href={href} target="_blank" rel="noreferrer noopener">
            {renderInlineMarkdown(match[6], key)}
          </a>,
        );
      } else {
        nodes.push(match[6]);
      }
    } else if (match[8]) {
      nodes.push(<em key={key}>{renderInlineMarkdown(match[8].slice(1, -1), key)}</em>);
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export function stripMarkdownToPlainText(text: string): string {
  return text
    .replace(/```[\w+-]*\n?/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface AiMarkdownProps {
  content: string;
  streaming?: boolean;
}

export const AiMarkdown: React.FC<AiMarkdownProps> = ({ content, streaming = false }) => {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // 1. Fenced code block
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const lang = fenceMatch[1];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <div key={`b-${blockKey++}`} className="ai-md-codeblock">
          {lang && <div className="ai-md-codeblock-lang">{lang}</div>}
          <pre className="ai-md-pre">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // 2. Headings (# - ######)
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1].length);
      const headingContent = renderInlineMarkdown(headingMatch[2], `h-${blockKey}`);
      const k = `b-${blockKey++}`;
      if (level === 1) blocks.push(<h1 key={k} className="ai-md-h1">{headingContent}</h1>);
      else if (level === 2) blocks.push(<h2 key={k} className="ai-md-h2">{headingContent}</h2>);
      else if (level === 3) blocks.push(<h3 key={k} className="ai-md-h3">{headingContent}</h3>);
      else blocks.push(<h4 key={k} className="ai-md-h4">{headingContent}</h4>);
      i++;
      continue;
    }

    // 3. Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push(<hr key={`b-${blockKey++}`} className="ai-md-hr" />);
      i++;
      continue;
    }

    // 4. GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      const aligns = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (TABLE_SEP_RE.test(lines[i])) {
          i++;
          continue;
        }
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <div key={k} className="ai-md-table-wrap">
          <table className="ai-md-table">
            <thead>
              <tr>
                {headers.map((cell, colIdx) => (
                  <th key={colIdx} style={{ textAlign: aligns[colIdx] ?? 'left' }}>
                    {renderInlineMarkdown(cell, `${k}-th-${colIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.length > 0 && (
              <tbody>
                {rows.map((row, rowIdx) => (
                  <tr key={rowIdx}>
                    {headers.map((_, colIdx) => (
                      <td key={colIdx} style={{ textAlign: aligns[colIdx] ?? 'left' }}>
                        {renderInlineMarkdown(row[colIdx] ?? '', `${k}-td-${rowIdx}-${colIdx}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>,
      );
      continue;
    }

    // 5. Blockquote
    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        const m = QUOTE_RE.exec(lines[i]);
        quoteLines.push(m ? m[1] : '');
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <blockquote key={k} className="ai-md-quote">
          {quoteLines.map((qLine, idx) => (
            <React.Fragment key={idx}>
              {idx > 0 && <br />}
              {renderInlineMarkdown(qLine, `${k}-${idx}`)}
            </React.Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // 6. Unordered list
    if (UL_RE.test(line)) {
      const items: Array<{ indent: number; text: string }> = [];
      while (i < lines.length) {
        const m = UL_RE.exec(lines[i]);
        if (!m) break;
        items.push({ indent: m[1].length, text: m[2] });
        i++;
      }
      const k = `b-${blockKey++}`;
      blocks.push(
        <ul key={k} className="ai-md-list ai-md-ul">
          {items.map((item, idx) => (
            <li key={idx} className={item.indent >= 2 ? 'ai-md-li-nested' : undefined}>
              {renderInlineMarkdown(item.text, `${k}-li-${idx}`)}
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    // 7. Ordered list
    if (OL_RE.test(line)) {
      const items: Array<{ num: number; indent: number; text: string }> = [];
      while (i < lines.length) {
        const m = OL_RE.exec(lines[i]);
        if (!m) break;
        items.push({ indent: m[1].length, num: Number(m[2]), text: m[3] });
        i++;
      }
      const k = `b-${blockKey++}`;
      const startNum = items[0]?.num ?? 1;
      blocks.push(
        <ol key={k} className="ai-md-list ai-md-ol" start={startNum > 1 ? startNum : undefined}>
          {items.map((item, idx) => (
            <li key={idx} className={item.indent >= 2 ? 'ai-md-li-nested' : undefined}>
              {renderInlineMarkdown(item.text, `${k}-li-${idx}`)}
            </li>
          ))}
        </ol>,
      );
      continue;
    }

    // 8. Paragraph (consume lines until blank line or another block start)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]);
      i++;
    }
    const k = `b-${blockKey++}`;
    blocks.push(
      <p key={k} className="ai-md-p">
        {paraLines.map((pLine, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInlineMarkdown(pLine, `${k}-${idx}`)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div className={`ai-md${streaming ? ' is-streaming' : ''}`}>
      {blocks}
      {streaming && <span className="ai-cursor" aria-hidden="true" />}
    </div>
  );
};
