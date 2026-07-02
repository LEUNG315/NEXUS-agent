import React, { useState, useMemo } from 'react';

interface DiffHunk {
  index: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
}

interface DiffLine {
  type: 'context' | 'add' | 'remove';
  content: string;
  oldLineNum?: number;
  newLineNum?: number;
}

function parseDiff(diffText: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  const lines = diffText.split('\n');
  let currentHunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  let hunkIndex = 0;

  for (const line of lines) {
    const hunkMatch = line.match(/^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@(.*)/);
    if (hunkMatch) {
      if (currentHunk) hunks.push(currentHunk);
      oldLine = parseInt(hunkMatch[1], 10);
      newLine = parseInt(hunkMatch[3], 10);
      currentHunk = {
        index: hunkIndex++,
        oldStart: oldLine,
        oldLines: parseInt(hunkMatch[2] || '1', 10),
        newStart: newLine,
        newLines: parseInt(hunkMatch[4] || '1', 10),
        header: hunkMatch[5].trim(),
        lines: [],
      };
      continue;
    }

    if (currentHunk) {
      if (line.startsWith('-')) {
        currentHunk.lines.push({ type: 'remove', content: line.slice(1), oldLineNum: oldLine++ });
      } else if (line.startsWith('+')) {
        currentHunk.lines.push({ type: 'add', content: line.slice(1), newLineNum: newLine++ });
      } else if (line.startsWith(' ') || line === '') {
        const content = line.startsWith(' ') ? line.slice(1) : line;
        currentHunk.lines.push({ type: 'context', content, oldLineNum: oldLine++, newLineNum: newLine++ });
      }
    }
  }

  if (currentHunk) hunks.push(currentHunk);
  return hunks;
}

interface DiffViewerProps {
  diffText: string;
  filePath?: string;
  onAcceptHunk?: (hunkIndex: number) => void;
  onRejectHunk?: (hunkIndex: number) => void;
  onAcceptAll?: () => void;
  onRejectAll?: () => void;
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  diffText,
  filePath,
  onAcceptHunk,
  onRejectHunk,
  onAcceptAll,
  onRejectAll,
}) => {
  const hunks = useMemo(() => parseDiff(diffText), [diffText]);
  const [rejectedHunks, setRejectedHunks] = useState<Set<number>>(new Set());
  const [acceptedHunks, setAcceptedHunks] = useState<Set<number>>(new Set());

  const handleAccept = (index: number) => {
    const newAccepted = new Set(acceptedHunks);
    newAccepted.add(index);
    setAcceptedHunks(newAccepted);
    setRejectedHunks((prev) => { const n = new Set(prev); n.delete(index); return n; });
    onAcceptHunk?.(index);
  };

  const handleReject = (index: number) => {
    const newRejected = new Set(rejectedHunks);
    newRejected.add(index);
    setRejectedHunks(newRejected);
    setAcceptedHunks((prev) => { const n = new Set(prev); n.delete(index); return n; });
    onRejectHunk?.(index);
  };

  const handleAcceptAll = () => {
    setAcceptedHunks(new Set(hunks.map((h) => h.index)));
    setRejectedHunks(new Set());
    onAcceptAll?.();
  };

  const handleRejectAll = () => {
    setRejectedHunks(new Set(hunks.map((h) => h.index)));
    setAcceptedHunks(new Set());
    onRejectAll?.();
  };

  if (!diffText.trim()) {
    return (
      <div className="diff-viewer">
        <div className="diff-empty">No changes to display.</div>
      </div>
    );
  }

  return (
    <div className="diff-viewer">
      <div className="diff-header">
        <div className="diff-filepath">{filePath || 'Changes'}</div>
        <div className="diff-actions">
          <button className="btn-primary btn-sm" onClick={handleAcceptAll}>Accept All</button>
          <button className="btn-danger btn-sm" onClick={handleRejectAll}>Reject All</button>
        </div>
      </div>

      <div className="diff-hunks">
        {hunks.map((hunk) => {
          const isAccepted = acceptedHunks.has(hunk.index);
          const isRejected = rejectedHunks.has(hunk.index);

          return (
            <div
              key={hunk.index}
              className={`diff-hunk ${isAccepted ? 'hunk-accepted' : ''} ${isRejected ? 'hunk-rejected' : ''}`}
            >
              <div className="diff-hunk-header">
                <span className="diff-hunk-range">{hunk.header}</span>
                <div className="diff-hunk-actions">
                  <button
                    className="btn-accept"
                    onClick={() => handleAccept(hunk.index)}
                    disabled={isAccepted}
                    title="Accept this hunk"
                  >
                    ✓
                  </button>
                  <button
                    className="btn-reject"
                    onClick={() => handleReject(hunk.index)}
                    disabled={isRejected}
                    title="Reject this hunk"
                  >
                    ✗
                  </button>
                </div>
              </div>

              <div className="diff-hunk-lines">
                {hunk.lines.map((line, i) => (
                  <div
                    key={i}
                    className={`diff-line diff-line-${line.type} ${isRejected && line.type === 'add' ? 'line-dimmed' : ''}`}
                  >
                    <span className="diff-line-old-num">{line.oldLineNum ?? ''}</span>
                    <span className="diff-line-new-num">{line.newLineNum ?? ''}</span>
                    <span className="diff-line-prefix">
                      {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}
                    </span>
                    <span className="diff-line-content">{line.content}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
