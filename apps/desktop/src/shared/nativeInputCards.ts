/**
 * The cards ADE draws itself in place of a plain question: the private secret
 * card, the connect card, the MCP server card, the computer removal card and
 * the secure sign-in card. The composer, the
 * transcript and the chat pane each ask which one a request is; this is the
 * one place that answers, so a new card is added here once.
 */
import {
  readCloudLaneApprovalCard,
  type CloudLaneApprovalCardMetadata,
} from "./cloudLaneApprovalCard";
import {
  readComposioConnectCard,
  readConnectionApprovalCard,
  type ComposioConnectCardMetadata,
  type ConnectionApprovalCardMetadata,
} from "./composioConnections";
import { readIntegrationConnectRequestCard, type IntegrationConnectRequestCard } from "./integrationConnect";
import { readMachineRemovalRequestCard, type MachineRemovalRequestCard } from "./machineRemovalRequest";
import { readMcpServerRequestCard, type McpServerRequestCard } from "./mcpServerRequest";
import { readPasswordLoginRequestCard, type PasswordLoginRequestCard } from "./passwordLoginRequest";
import { readProjectSecretRequestCard, type ProjectSecretRequestCard } from "./projectSecretRequest";
import type { PendingInputRequest } from "./types/chat";

export type NativeInputCard =
  | { kind: "secret"; card: ProjectSecretRequestCard }
  | { kind: "connect"; card: IntegrationConnectRequestCard }
  | { kind: "mcp-server"; card: McpServerRequestCard }
  | { kind: "machine-removal"; card: MachineRemovalRequestCard }
  | { kind: "login"; card: PasswordLoginRequestCard }
  | { kind: "connection-approval"; card: ConnectionApprovalCardMetadata }
  | { kind: "composio-connect"; card: ComposioConnectCardMetadata }
  | { kind: "cloud-lane-approval"; card: CloudLaneApprovalCardMetadata };

export function readNativeInputCard(
  request: Pick<PendingInputRequest, "providerMetadata"> | null | undefined,
): NativeInputCard | null {
  if (!request) return null;
  const secret = readProjectSecretRequestCard(request);
  if (secret) return { kind: "secret", card: secret };
  const connect = readIntegrationConnectRequestCard(request);
  if (connect) return { kind: "connect", card: connect };
  const mcpServer = readMcpServerRequestCard(request);
  if (mcpServer) return { kind: "mcp-server", card: mcpServer };
  const machineRemoval = readMachineRemovalRequestCard(request);
  if (machineRemoval) return { kind: "machine-removal", card: machineRemoval };
  const login = readPasswordLoginRequestCard(request);
  if (login) return { kind: "login", card: login };
  const connectionApproval = readConnectionApprovalCard(request);
  if (connectionApproval) return { kind: "connection-approval", card: connectionApproval };
  const composioConnect = readComposioConnectCard(request);
  if (composioConnect) return { kind: "composio-connect", card: composioConnect };
  const cloudLaneApproval = readCloudLaneApprovalCard(request);
  if (cloudLaneApproval) return { kind: "cloud-lane-approval", card: cloudLaneApproval };
  return null;
}

/**
 * The card shows why its last answer did not go through (a refused key, a
 * failed save) itself, so the chat does not show that error a second time.
 */
export function cardShowsOwnError(card: NativeInputCard | null): boolean {
  return card?.kind === "connect"
    || card?.kind === "mcp-server"
    || card?.kind === "machine-removal"
    || card?.kind === "login"
    || card?.kind === "connection-approval"
    || card?.kind === "composio-connect"
    || card?.kind === "cloud-lane-approval";
}
