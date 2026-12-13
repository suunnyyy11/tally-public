"use client";

import { useState, useTransition } from "react";
import { createCategoryAction, deleteCategoryAction, renameCategoryAction } from "@/app/(app)/actions";
import type { Category } from "@/lib/money/types";

export function CategoryManager({ categories }: { categories: Category[] }) {
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [pending, startTransition] = useTransition();

  function run(fn: () => Promise<{ ok: true } | { ok: false; error: string }>, done: () => void) {
    setError(null);
    startTransition(async () => {
      let res: { ok: true } | { ok: false; error: string };
      try {
        res = await fn();
      } catch {
        setError("Couldn't save. Check your connection and try again.");
        return;
      }
      if (!res.ok) setError(res.error);
      else done();
    });
  }

  return (
    <>
      {error && (
        <p role="alert" style={{ color: "var(--red)", fontWeight: 600 }}>
          {error}
        </p>
      )}
      <ul className="list">
        {categories.map((c) => (
          <li key={c.id} className="row" style={{ gridTemplateColumns: "minmax(0,1fr) auto" }}>
            {editing === c.id ? (
              <form
                style={{ display: "flex", gap: 8 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  run(() => renameCategoryAction(c.id, draft), () => setEditing(null));
                }}
              >
                <input
                  className="field"
                  style={{ margin: 0 }}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  aria-label={`New name for ${c.name}`}
                  autoFocus
                />
                <button className="go" style={{ width: "auto", padding: "0 18px" }} disabled={pending}>
                  Save
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  Cancel
                </button>
              </form>
            ) : (
              <span className="nm">{c.name}</span>
            )}
            {!c.isSystem && editing !== c.id && (
              <span style={{ display: "flex", gap: 8 }}>
                {confirmingId === c.id ? (
                  <>
                    <button
                      style={{ color: "var(--red)", fontWeight: 700 }}
                      disabled={pending}
                      onClick={() => run(() => deleteCategoryAction(c.id), () => setConfirmingId(null))}
                    >
                      Yes, delete {c.name}
                    </button>
                    <button onClick={() => setConfirmingId(null)}>Keep</button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => {
                        setEditing(c.id);
                        setDraft(c.name);
                        setConfirmingId(null);
                      }}
                    >
                      Rename
                    </button>
                    <button style={{ color: "var(--red)" }} onClick={() => setConfirmingId(c.id)}>
                      Delete
                    </button>
                  </>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      <form
        style={{ display: "flex", gap: 8, marginTop: 18 }}
        onSubmit={(e) => {
          e.preventDefault();
          run(() => createCategoryAction(newName), () => setNewName(""));
        }}
      >
        <input
          className="field"
          style={{ margin: 0 }}
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New category name"
          aria-label="New category name"
          autoComplete="off"
        />
        <button className="go" style={{ width: "auto", padding: "0 18px" }} disabled={pending}>
          Add category
        </button>
      </form>
    </>
  );
}
