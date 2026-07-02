// NotebookEdit — edit Jupyter notebook cells (replace, insert, delete)
// Claude Code parity: NotebookEdit tool
import type { ToolManifest, ToolResult } from '@nexus-ai/shared';

export const notebookEditTool: ToolManifest = {
  definition: {
    name: 'NotebookEdit',
    description: 'Replace, insert, or delete a cell in a Jupyter notebook (.ipynb file). Set edit_mode to "replace" (default), "insert" (after cell_id), or "delete".',
    parameters: {
      type: 'object',
      properties: {
        notebook_path: { type: 'string', description: 'Absolute path to the .ipynb file' },
        cell_id: { type: 'string', description: 'ID of the cell to edit. Required for replace and delete. For insert, new cell goes after this one (or at beginning if omitted).' },
        cell_type: { type: 'string', enum: ['code', 'markdown'], description: 'Cell type. Required when inserting a new cell.' },
        edit_mode: { type: 'string', enum: ['replace', 'insert', 'delete'], description: 'Edit mode: replace (default), insert, or delete' },
        new_source: { type: 'string', description: 'New source content for the cell' },
      },
      required: ['notebook_path'],
    },
    requiresConfirmation: false,
  },
  permission: 'allow',
  handler: async (args: Record<string, unknown>) => {
    const notebookPath = args.notebook_path as string;
    let cellId = args.cell_id as string | undefined;
    const cellType = (args.cell_type as string) ?? 'code';
    const editMode = (args.edit_mode as string) ?? 'replace';
    const newSource = args.new_source as string | undefined;

    try {
      const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
      if (!existsSync(notebookPath)) {
        return { toolCallId: '', output: JSON.stringify({ error: `Notebook not found: ${notebookPath}` }) };
      }

      const raw = readFileSync(notebookPath, 'utf-8');
      const notebook = JSON.parse(raw);

      if (!notebook.cells || !Array.isArray(notebook.cells)) {
        return { toolCallId: '', output: JSON.stringify({ error: 'Invalid notebook format: missing cells array' }) };
      }

      switch (editMode) {
        case 'replace': {
          if (!cellId) return { toolCallId: '', output: JSON.stringify({ error: 'cell_id required for replace mode' }) };
          const cellIdx = notebook.cells.findIndex((c: { id?: string }) => c.id === cellId);
          if (cellIdx === -1) return { toolCallId: '', output: JSON.stringify({ error: `Cell not found: ${cellId}` }) };
          if (newSource !== undefined) notebook.cells[cellIdx].source = newSource;
          if (cellType) notebook.cells[cellIdx].cell_type = cellType;
          break;
        }
        case 'insert': {
          const newCell: Record<string, unknown> = {
            id: `cell-${crypto.randomUUID().slice(0, 8)}`,
            cell_type: cellType || 'code',
            source: newSource || '',
            metadata: {},
            outputs: cellType === 'code' ? [] : undefined,
          };
          if (cellId) {
            const insertIdx = notebook.cells.findIndex((c: { id?: string }) => c.id === cellId);
            if (insertIdx === -1) return { toolCallId: '', output: JSON.stringify({ error: `Cell not found: ${cellId}` }) };
            notebook.cells.splice(insertIdx + 1, 0, newCell);
          } else {
            notebook.cells.unshift(newCell);
          }
          cellId = newCell.id as string;
          break;
        }
        case 'delete': {
          if (!cellId) return { toolCallId: '', output: JSON.stringify({ error: 'cell_id required for delete mode' }) };
          const delIdx = notebook.cells.findIndex((c: { id?: string }) => c.id === cellId);
          if (delIdx === -1) return { toolCallId: '', output: JSON.stringify({ error: `Cell not found: ${cellId}` }) };
          notebook.cells.splice(delIdx, 1);
          break;
        }
        default:
          return { toolCallId: '', output: JSON.stringify({ error: `Unknown edit_mode: ${editMode}` }) };
      }

      writeFileSync(notebookPath, JSON.stringify(notebook, null, 1), 'utf-8');

      return {
        toolCallId: '',
        output: JSON.stringify({ success: true, notebook_path: notebookPath, cell_id: cellId, edit_mode: editMode, cell_count: notebook.cells.length }),
      };
    } catch (err) {
      return { toolCallId: '', output: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) };
    }
  },
};
