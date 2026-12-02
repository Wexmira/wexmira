/** Data flows (where personal data goes) with country, transfer safeguard, processor and DPA; the sub-processor register. */
import { useState } from "react";
import { Download } from "lucide-react";
import { tool } from "../../api";
import { Messages, useAction, useLoad } from "../../components/email/shared";

interface Flow {
  id: string;
  kind: string;
  name: string;
  detail: string;
  processor: boolean;
  country: string | null;
  safeguard: string | null;
  processorName: string | null;
  dpa: string | null;
  notes: string | null;
}

export function Flows() {
  const list = useLoad(() => tool<Flow[]>("list_data_flows"), [], []);
  const act = useAction(list.reload);
  const [edit, setEdit] = useState<Record<string, Partial<Flow>>>({});
  const val = (f: Flow, k: "country" | "safeguard" | "processorName" | "dpa") => (edit[f.id]?.[k] ?? f[k] ?? "") as string;
  const set = (f: Flow, k: string, v: string) => setEdit({ ...edit, [f.id]: { ...edit[f.id], [k]: v } });
  return (
    <div>
      <h1>Data flows</h1>
      <p className="muted">
        Where personal data goes, generated from this instance's configuration. Record the country or region of each, the safeguard for transfers outside the EEA (adequacy decision, Standard Contractual Clauses 2021/914...) and whether you have a data processing agreement. Self-hosting is the data-residency feature: you choose where the server, database and backups live.
      </p>
      <Messages error={list.error || act.error} notice={act.notice} />
      <div className="row">
        <span className="spacer" />
        <a className="button ghost" href="/api/privacy/subprocessors?format=md">
          <Download size={15} aria-hidden="true" /> Sub-processor register (Markdown)
        </a>
        <a className="button ghost" href="/api/privacy/subprocessors?format=csv">
          CSV
        </a>
      </div>
      <table className="table scroll-sm flows" aria-label="Data flows">
        <thead>
          <tr>
            <th>Flow</th>
            <th>Country / region</th>
            <th>Transfer safeguard</th>
            <th>Processor</th>
            <th>DPA</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.data.map((f) => (
            <tr key={f.id}>
              <td>
                <strong>{f.name}</strong> {f.processor && <span className="pill">processor</span>}
                <div className="muted small">{f.detail}</div>
              </td>
              <td>
                <input aria-label={`Country of ${f.name}`} value={val(f, "country")} onChange={(e) => set(f, "country", e.target.value)} />
              </td>
              <td>
                <input aria-label={`Safeguard of ${f.name}`} value={val(f, "safeguard")} onChange={(e) => set(f, "safeguard", e.target.value)} placeholder="in the EEA / adequacy / SCCs" />
              </td>
              <td>
                <input aria-label={`Processor of ${f.name}`} value={val(f, "processorName")} onChange={(e) => set(f, "processorName", e.target.value)} />
              </td>
              <td>
                <input aria-label={`DPA of ${f.name}`} value={val(f, "dpa")} onChange={(e) => set(f, "dpa", e.target.value)} placeholder="signed 2026-03" />
              </td>
              <td>
                <button
                  className="ghost"
                  disabled={!edit[f.id]}
                  onClick={() =>
                    void act.run(async () => {
                      await tool("annotate_data_flow", { flowId: f.id, country: val(f, "country") || null, safeguard: val(f, "safeguard") || null, processor: val(f, "processorName") || null, dpa: val(f, "dpa") || null });
                      const { [f.id]: _drop, ...rest } = edit;
                      setEdit(rest);
                    }, "Saved")
                  }
                >
                  Save
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
