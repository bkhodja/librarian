import React, { useState } from 'react';
import Combobox from './Combobox';
import ModalPortal from './ModalPortal';

function BulkActionsModal({ isOpen, onClose, selectedBooks, onBulkAction, allTags }) {
  const [selectedAction, setSelectedAction] = useState('');
  const [newTag, setNewTag] = useState('');
  const [tagsToAdd, setTagsToAdd] = useState([]);

  if (!isOpen) return null;

  // Several can be given at once, separated by commas.
  const withTyped = (text) => {
    const typed = text.split(',').map((t) => t.trim()).filter(Boolean);
    return [...new Set([...tagsToAdd, ...typed])];
  };

  const addTag = (text) => {
    setTagsToAdd(withTyped(text));
    setNewTag('');
  };

  const handleActionSubmit = async () => {
    if (!selectedAction) return;

    switch (selectedAction) {
      case 'addTags':
        // Whatever is still in the box counts too: Apply without Enter.
        if (withTyped(newTag).length > 0) {
          await onBulkAction('addTags', { tags: withTyped(newTag) });
        }
        break;
      case 'delete':
        // The app asks for confirmation, listing what will be deleted.
        await onBulkAction('delete', {});
        break;
      default:
        break;
    }

    // Reset and close
    setSelectedAction('');
    setNewTag('');
    setTagsToAdd([]);
    onClose();
  };

  return (
    <ModalPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/25 p-4 backdrop-blur-sm">
        <div className="rounded-xl bg-surface ring-1 ring-hairline shadow-2xl p-5 max-w-md w-full">
          <h2 className="text-xl font-semibold mb-4">
            Bulk Actions for {selectedBooks.length} Book{selectedBooks.length !== 1 ? 's' : ''}
          </h2>
  
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-ink-muted mb-2">
                Select Action
              </label>
              <select
                className="w-full p-2 border border-hairline rounded-md"
                value={selectedAction}
                onChange={(e) => setSelectedAction(e.target.value)}
              >
                <option value="">Choose an action...</option>
                <option value="addTags">Add Tags</option>
                <option value="delete">Delete Books</option>
              </select>
            </div>
  
            {selectedAction === 'addTags' && (
              <div>
                <label className="block text-sm font-medium text-ink-muted mb-2">
                  Tags to add
                </label>
                {tagsToAdd.length > 0 && (
                  <div className="flex flex-wrap gap-2 mb-2">
                    {tagsToAdd.map((tag) => (
                      <span
                        key={tag}
                        className="px-3 py-1 bg-accent-soft text-accent-ink rounded-full text-sm flex items-center gap-1"
                      >
                        {tag}
                        <button
                          onClick={() => setTagsToAdd(tagsToAdd.filter((t) => t !== tag))}
                          aria-label={`Remove ${tag}`}
                          className="ml-1"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <Combobox
                  freeText
                  inputClassName="p-2 border border-hairline rounded-md focus:outline-none focus:ring-2 focus:ring-accent"
                  placeholder="Type a tag and press Enter"
                  title="Type to see the tags already in the library"
                  value={newTag}
                  onChange={setNewTag}
                  onSubmit={addTag}
                  options={allTags
                    .filter((t) => !tagsToAdd.includes(t))
                    .map((t) => ({ value: t, label: t }))}
                />
              </div>
            )}
  
            {selectedAction === 'delete' && (
              <div className="bg-red-500/10 p-3 rounded-md">
                <p className="text-red-700 dark:text-red-300 text-sm">
                  ⚠️ This action cannot be undone. The selected books will be permanently removed from your library.
                </p>
              </div>
            )}
          </div>
  
          <div className="flex justify-end space-x-3 mt-6">
            <button
              onClick={onClose}
              className="px-4 py-2 text-ink-muted border border-hairline rounded-md hover:bg-surface-sunken"
            >
              Cancel
            </button>
            <button
              onClick={handleActionSubmit}
              disabled={!selectedAction || (selectedAction === 'addTags' && !newTag.trim() && tagsToAdd.length === 0)}
              className="px-4 py-2 bg-accent text-white rounded-md hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply Action
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

export default BulkActionsModal;