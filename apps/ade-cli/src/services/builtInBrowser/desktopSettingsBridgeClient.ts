import { BRAND } from "../../../../desktop/src/shared/brand";
import type { DesktopAppSettingsPort, DesktopAppSettingValue } from "../../../../desktop/src/shared/desktopAppSettings";
import { AdeExpectedError } from "../../../../desktop/src/shared/expectedError";
import { JsonRpcResponseError } from "../../lib/jsonRpcClient";
import { createDesktopBridgeConnection } from "./desktopBridgeConnection";

/** The desktop app's own settings as the brain reaches them, over the desktop bridge. */
export const DESKTOP_SETTINGS_BRIDGE_PREFIX = "desktop_settings.";

const TIMEOUT_MS = 10_000;
const NO_DESKTOP = `This setting is kept by the ${BRAND.NAME} desktop app. Open ${BRAND.NAME} on this computer and try again.`;

export function createDesktopSettingsBridgeClient(args: { socketPath: string }): DesktopAppSettingsPort & { dispose(): void } {
  const connection = createDesktopBridgeConnection({ ...args, unavailableMessage: NO_DESKTOP, closedMessage: NO_DESKTOP });
  const call = async <T>(method: string, params: Record<string, unknown>): Promise<T> => {
    try {
      return await connection.request<T>(`${DESKTOP_SETTINGS_BRIDGE_PREFIX}${method}`, params, TIMEOUT_MS);
    } catch (error) {
      // Anything but the app's own answer means no app is there to ask.
      throw new AdeExpectedError(error instanceof JsonRpcResponseError ? error.message : NO_DESKTOP, "environment");
    }
  };
  return {
    get: async (setting) => (await call<{ value: DesktopAppSettingValue }>("get", { setting })).value,
    set: async (setting, value) => {
      await call("set", { setting, ...(value === undefined ? {} : { value }) });
    },
    dispose: () => connection.close(),
  };
}
