import { ModernRow, ModernRows, ModernSection, SettingsToggle } from "./primitives";
import { useChatConfigToggle } from "./useChatConfigToggle";

/** What agents in this project's chats may use. The same on every computer. */
export function ChatAgentsSection() {
  const questions = useChatConfigToggle("autoAllowAskUser", { defaultOn: true });
  const piExtensions = useChatConfigToggle("piExtensionsEnabled", { defaultOn: true });
  if (questions.onWeb) return null;

  const rows = [
    {
      anchor: "agent-questions",
      title: "Let agents ask you questions",
      hint: "Off, Claude and Codex need your approval before they can show a question.",
      setting: questions,
    },
    {
      anchor: "pi-extensions",
      title: "Use your Pi extensions",
      hint: "In Pi chats with full access. Off, they run with Pi's built-in tools only.",
      setting: piExtensions,
    },
  ];

  return (
    <ModernSection group="Agent behavior" title="Agents" hint="What agents can use in this project's chats.">
      <ModernRows>
        {rows.map(({ anchor, title, hint, setting }) => (
          <ModernRow
            key={anchor}
            anchor={anchor}
            title={title}
            hint={setting.status === "failed" ? "Couldn't load this setting." : hint}
            control={(
              <SettingsToggle
                label={title}
                checked={setting.enabled}
                disabled={setting.status !== "loaded" || setting.saving}
                onChange={(value) => void setting.save(value)}
              />
            )}
          />
        ))}
      </ModernRows>
    </ModernSection>
  );
}
