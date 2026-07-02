import React, { useState } from 'react';
import { DiffViewer } from '../components/diff/DiffViewer.js';

const SAMPLE_DIFF = `--- a/src/example.ts
+++ b/src/example.ts
@@ -1,5 +1,6 @@
 import { foo } from './foo';
+import { bar } from './bar';

 function main() {
-  console.log("old");
+  console.log("new");
+  bar.init();
 }
@@ -10,3 +11,3 @@
 function helper() {
-  return "old helper";
+  return "new helper";
 }
`;

export const DiffPage: React.FC = () => {
  const [diffText, setDiffText] = useState(SAMPLE_DIFF);

  return (
    <div className="diff-page" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0 }}>
        <textarea
          value={diffText}
          onChange={(e) => setDiffText(e.target.value)}
          style={{
            width: '100%',
            minHeight: '80px',
            background: 'var(--bg-primary)',
            color: 'var(--text-primary)',
            border: '1px solid var(--border)',
            borderRadius: '6px',
            padding: '8px 12px',
            fontFamily: 'var(--font-mono)',
            fontSize: '12px',
            resize: 'vertical',
          }}
          placeholder="Paste a unified diff here..."
        />
      </div>
      <div style={{ flex: 1, overflow: 'hidden' }}>
        <DiffViewer
          diffText={diffText}
          filePath="changes.diff"
          onAcceptHunk={(i) => console.log('Accepted hunk', i)}
          onRejectHunk={(i) => console.log('Rejected hunk', i)}
        />
      </div>
    </div>
  );
};
