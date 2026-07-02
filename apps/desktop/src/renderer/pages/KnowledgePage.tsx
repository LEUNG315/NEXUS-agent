import React, { useEffect, useState } from 'react';
import { ipc } from '../lib/ipc.js';
import type { KnowledgeDocument } from '@nexus-ai/shared';

export const KnowledgePage: React.FC = () => {
  const [documents, setDocuments] = useState<KnowledgeDocument[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    loadDocuments();
  }, []);

  const loadDocuments = async () => {
    try {
      const docs = await ipc.knowledge.list();
      setDocuments(docs);
    } catch (err) {
      console.error('Failed to load documents:', err);
    }
  };

  const handleImport = async () => {
    setLoading(true);
    try {
      // In a real Electron app, this would use dialog.showOpenDialog
      // For now, using a simple prompt fallback
      const path = prompt('Enter the full path to a .txt or .md file:');
      if (!path) return;
      await ipc.knowledge.import(path);
      await loadDocuments();
    } catch (err) {
      console.error('Failed to import document:', err);
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await ipc.knowledge.delete(id);
      setDocuments((d) => d.filter((doc) => doc.id !== id));
    } catch (err) {
      console.error('Failed to delete document:', err);
    }
  };

  const handleSearch = async () => {
    if (!searchQuery.trim()) return;
    setLoading(true);
    try {
      const results = await ipc.knowledge.search(searchQuery);
      console.log('Search results:', results);
    } catch (err) {
      console.error('Search failed:', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="knowledge-page">
      <div className="knowledge-header">
        <h2>Knowledge Base</h2>
        <button
          className="btn-primary"
          onClick={handleImport}
          disabled={loading}
        >
          {loading ? 'Importing...' : 'Import Document'}
        </button>
      </div>

      <div className="knowledge-search">
        <input
          type="text"
          className="chat-input"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
          placeholder="Search your knowledge base..."
        />
        <button
          className="btn-secondary"
          onClick={handleSearch}
          disabled={!searchQuery.trim() || loading}
        >
          Search
        </button>
      </div>

      {documents.length === 0 ? (
        <div className="empty-state">
          <p>No documents imported yet. Import txt or md files to build your knowledge base.</p>
        </div>
      ) : (
        <div className="knowledge-doc-list">
          {documents.map((doc) => (
            <div key={doc.id} className="knowledge-doc-card">
              <div className="doc-card-header">
                <span className="doc-title">{doc.title}</span>
                <span className="doc-type">{doc.fileType.toUpperCase()}</span>
              </div>
              <div className="doc-card-meta">
                <span>{doc.fileName}</span>
                <span>{doc.chunkCount} chunks</span>
                <span>{new Date(doc.importedAt).toLocaleDateString()}</span>
              </div>
              <div className="doc-card-actions">
                <button
                  className="btn-danger"
                  onClick={() => handleDelete(doc.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
