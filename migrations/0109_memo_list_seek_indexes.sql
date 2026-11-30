-- Match the complete list order so a continuation seeks instead of sorting the
-- workspace again. Title directions need separate indexes: their pinned/time/id
-- tie-breakers remain descending in both directions.
CREATE INDEX idx_memos_workspace_list_updated
  ON memos(workspace_id, is_deleted, is_pinned DESC, updated_at DESC, id DESC);
CREATE INDEX idx_memos_workspace_list_created
  ON memos(workspace_id, is_deleted, is_pinned DESC, created_at DESC, id DESC);
CREATE INDEX idx_memos_workspace_list_title_asc
  ON memos(workspace_id, is_deleted, is_pinned DESC,
    LOWER(COALESCE(NULLIF(title, ''), '无标题笔记')) ASC, updated_at DESC, id DESC);
CREATE INDEX idx_memos_workspace_list_title_desc
  ON memos(workspace_id, is_deleted, is_pinned DESC,
    LOWER(COALESCE(NULLIF(title, ''), '无标题笔记')) DESC, updated_at DESC, id DESC);
CREATE INDEX idx_memos_workspace_list_trash
  ON memos(workspace_id, is_deleted, deleted_at DESC, id DESC);
