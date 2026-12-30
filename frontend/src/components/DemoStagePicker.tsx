/** Demo sites only: lets an admin jump the fake season to a moment in time. */
import { useEffect, useState } from "react";

import { useAuth } from "../auth/useAuth";
import { api } from "../lib/api";

interface DemoStage {
  id: string;
  label: string;
}

export default function DemoStagePicker() {
  const { user } = useAuth();
  const isAdmin = user?.is_admin ?? false;
  const [stages, setStages] = useState<DemoStage[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!isAdmin) return;
    api<DemoStage[]>("/api/demo/stages")
      .then(setStages)
      .catch(() => setStages([]));
  }, [isAdmin]);

  if (!isAdmin || stages.length === 0) return null;

  async function jump(stage: string) {
    setBusy(true);
    setFailed(false);
    try {
      await api("/api/demo/stage", {
        method: "POST",
        body: JSON.stringify({ stage }),
      });
      window.location.reload();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-2 font-medium">
      <span>{busy ? "Moving…" : failed ? "That failed. Jump to:" : "Jump to:"}</span>
      {stages.map((s) => (
        <button
          key={s.id}
          type="button"
          disabled={busy}
          onClick={() => void jump(s.id)}
          className="rounded border border-on-warning px-2 py-1 text-xs disabled:opacity-50"
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}
