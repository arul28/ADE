/**
 * The projects a secret is for, as the checkmark list an AI account's
 * computers use. "Every project" and picked projects exclude each other.
 */
import type { PasswordsProject } from "../../../../shared/types/passwords";
import { CheckMark } from "../providers/computers/AccountComputersMenu";
import "../providers/computers/computerSignIns.css";

export function SecretProjectsList({
  picked,
  onChange,
  projects,
  first,
  notes,
  locked,
}: {
  /** Project keys; `[null]` is every project. */
  picked: ReadonlyArray<string | null>;
  onChange: (next: Array<string | null>) => void;
  projects: readonly PasswordsProject[];
  /** Listed before the others, so what was ticked at the start is in view. */
  first: ReadonlyArray<string | null>;
  /** A second line for a project. */
  notes: ReadonlyMap<string | null, string>;
  /** Projects that can't be ticked. */
  locked?: ReadonlySet<string | null>;
}) {
  const rows: Array<{ scope: string | null; name: string }> = [
    { scope: null, name: "Every project" },
    ...projects.filter((project) => first.includes(project.scope)),
    ...projects.filter((project) => !first.includes(project.scope)),
  ];
  const toggle = (scope: string | null) => {
    if (picked.includes(scope)) onChange(picked.filter((other) => other !== scope));
    else onChange(scope === null ? [null] : [...picked.filter((other) => other !== null), scope]);
  };
  return (
    <div className="ade-pw-field" role="group" aria-label="Projects">
      <span>Projects</span>
      <div className="ade-pw-projects">
        {rows.map(({ scope, name }) => {
          const on = picked.includes(scope);
          const note = notes.get(scope);
          return (
            <div key={scope ?? ""} className="ade-acm-row">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                disabled={!on && locked?.has(scope)}
                className="ade-acm-pick"
                onClick={() => toggle(scope)}
              >
                <CheckMark on={on} />
                <span className="ade-acm-text">
                  <span className="ade-acm-name" data-ph-mask="">{name}</span>
                  {note ? <span className="ade-acm-status">{note}</span> : null}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
