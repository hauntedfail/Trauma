import { For, Show, createEffect, createSignal } from "solid-js";

export interface MemoryCommentItem {
  id: string;
  memoryId: string;
  author: string;
  body: string;
  createdAt: string;
  updatedAt: string;
}

interface MemoryCommentsSectionProps {
  memoryId: string;
}

function formatCommentTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function MemoryCommentsSection(props: MemoryCommentsSectionProps) {
  const [comments, setComments] = createSignal<MemoryCommentItem[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [draft, setDraft] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [deletingId, setDeletingId] = createSignal<string | null>(null);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null);

  const loadComments = async (memoryId: string) => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/memories/${encodeURIComponent(memoryId)}/comments`,
        {
          headers: { accept: "application/json" },
        },
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(body?.error ?? `Failed to load comments (${response.status})`);
      }
      const data = (await response.json()) as { comments?: MemoryCommentItem[] };
      setComments(Array.isArray(data.comments) ? data.comments : []);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to load comments",
      );
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    const memoryId = props.memoryId;
    if (memoryId.trim().length > 0) {
      void loadComments(memoryId);
    }
  });

  const handleSubmit = async (event?: SubmitEvent) => {
    event?.preventDefault();
    const body = draft();
    if (body.trim().length === 0 || submitting()) {
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/memories/${encodeURIComponent(props.memoryId)}/comments`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ body }),
        },
      );
      const data = (await response.json().catch(() => null)) as
        | { comment?: MemoryCommentItem; error?: string }
        | null;
      if (!response.ok || data?.comment === undefined) {
        throw new Error(data?.error ?? `Failed to post comment (${response.status})`);
      }
      const created = data.comment;
      setComments((prev) => [...prev, created]);
      setDraft("");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to post comment",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    if (deletingId() !== null) {
      return;
    }
    setDeletingId(commentId);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/memories/${encodeURIComponent(props.memoryId)}/comments/${encodeURIComponent(commentId)}`,
        {
          method: "DELETE",
          headers: { accept: "application/json" },
        },
      );
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as
          | { error?: string }
          | null;
        throw new Error(data?.error ?? `Failed to delete comment (${response.status})`);
      }
      setComments((prev) => prev.filter((item) => item.id !== commentId));
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to delete comment",
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleCopy = async (comment: MemoryCommentItem) => {
    try {
      await navigator.clipboard.writeText(comment.body);
      setCopiedId(comment.id);
      window.setTimeout(() => {
        setCopiedId((current) => (current === comment.id ? null : current));
      }, 1500);
    } catch {
      // Clipboard API may be unavailable in non-secure contexts.
    }
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSubmit();
    }
  };

  return (
    <section
      aria-label="Comments"
      class="mt-10 border-t border-trauma-border pt-8"
      data-memory-comments=""
      data-reader-noncontent=""
    >
      <div class="mb-4 flex items-center justify-between gap-2">
        <h2 class="m-0 text-base font-semibold text-trauma-text-primary">
          Comments
          <Show when={!loading()}>
            <span class="ml-2 text-xs font-normal text-trauma-text-muted">
              {comments().length}
            </span>
          </Show>
        </h2>
      </div>

      <Show when={errorMessage()}>
        {(message) => (
          <p
            class="mb-4 rounded-lg border border-trauma-danger bg-trauma-bg-elev px-3 py-2 text-sm font-medium text-trauma-danger"
            role="alert"
          >
            {message()}
          </p>
        )}
      </Show>

      <Show
        when={!loading()}
        fallback={
          <p class="mb-4 text-sm text-trauma-text-muted">Loading comments…</p>
        }
      >
        <Show when={comments().length > 0}>
          <ol class="mb-6 grid list-none gap-3 p-0" data-memory-comment-list="">
            <For each={comments()}>
              {(comment) => (
                <li
                  class="rounded-xl border border-trauma-border bg-trauma-bg-sunken p-4"
                  data-memory-comment-id={comment.id}
                >
                  <div class="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-trauma-text-muted">
                    <div class="flex items-center gap-2">
                      <span class="font-medium text-trauma-text-secondary">
                        {comment.author}
                      </span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={comment.createdAt}>
                        {formatCommentTimestamp(comment.createdAt)}
                      </time>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <button
                        class="trauma-control trauma-control-compact trauma-control-quiet text-xs"
                        type="button"
                        onClick={() => void handleCopy(comment)}
                      >
                        {copiedId() === comment.id ? "Copied" : "Copy"}
                      </button>
                      <button
                        class="trauma-control trauma-control-compact trauma-control-quiet text-xs text-trauma-danger"
                        disabled={deletingId() === comment.id}
                        type="button"
                        onClick={() => void handleDelete(comment.id)}
                      >
                        {deletingId() === comment.id ? "Deleting…" : "Delete"}
                      </button>
                    </div>
                  </div>
                  <pre class="m-0 max-h-[32rem] overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-trauma-text-primary">
                    {comment.body}
                  </pre>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </Show>

      <form
        class="grid gap-3"
        data-memory-comment-form=""
        onSubmit={(event) => void handleSubmit(event)}
      >
        <label class="sr-only" for="memory-comment-input">
          Add a comment
        </label>
        <textarea
          class="min-h-[7rem] w-full resize-y rounded-xl border border-trauma-border bg-trauma-bg-sunken px-3.5 py-2.5 font-mono text-xs leading-relaxed text-trauma-text-primary placeholder:text-trauma-text-muted focus:border-trauma-accent focus:outline-none"
          data-memory-comment-input=""
          disabled={submitting()}
          id="memory-comment-input"
          placeholder="Write a comment or paste output… (Ctrl+Enter / Cmd+Enter to post)"
          rows={5}
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
        />
        <div class="flex items-center justify-end gap-2">
          <button
            class="trauma-control trauma-control-primary"
            data-memory-comment-submit=""
            disabled={submitting() || draft().trim().length === 0}
            type="submit"
          >
            {submitting() ? "Posting…" : "Post comment"}
          </button>
        </div>
      </form>
    </section>
  );
}
