/**
 * Tool Registration
 * Exports all MCP tools for the TimeTree server.
 */

import type { TimeTreeAPIClient } from '../client/api.js';
import { createListCalendarsTool } from './calendar-tools.js';
import {
  createGetCalendarLabelsTool,
  createGetCalendarMembersTool,
  createGetCalendarVirtualMembersTool,
  createUpdateCalendarLabelsTool,
} from './calendar-metadata-tools.js';
import {
  createAddEventCommentTool,
  createDeleteEventCommentTool,
  createListEventCommentsTool,
  createUpdateEventCommentTool,
} from './comment-tools.js';
import {
  createCreateEventTool,
  createUpdateEventTool,
  createDeleteEventTool,
} from './event-crud-tools.js';
import { createGetEventsTool, createGetUpdatedEventsTool } from './event-tools.js';
import {
  createCreateMemoTool,
  createDeleteMemoTool,
  createListMemosTool,
  createUpdateMemoTool,
} from './memo-tools.js';

export interface ToolAnnotations {
  title?: string;
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint: boolean;
}

const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const CREATE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
// Updates replace existing values, so they count as destructive but are safe to repeat.
const UPDATE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};
const DELETE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

export const TOOL_ANNOTATIONS: Record<string, ToolAnnotations> = {
  list_calendars: READ_ONLY,
  get_events: READ_ONLY,
  get_updated_events: READ_ONLY,
  list_memos: READ_ONLY,
  list_event_comments: READ_ONLY,
  get_calendar_labels: READ_ONLY,
  get_calendar_members: READ_ONLY,
  get_calendar_virtual_members: READ_ONLY,
  create_event: CREATE,
  create_memo: CREATE,
  add_event_comment: CREATE,
  update_event: UPDATE,
  update_memo: UPDATE,
  update_event_comment: UPDATE,
  update_calendar_labels: UPDATE,
  delete_event: DELETE,
  delete_memo: DELETE,
  delete_event_comment: DELETE,
};

/** True when TIMETREE_READ_ONLY is set to a truthy value (1, true, yes, on). */
export function isReadOnlyMode(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.TIMETREE_READ_ONLY?.trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}

export function isWriteTool(name: string): boolean {
  const annotations = TOOL_ANNOTATIONS[name];
  return annotations !== undefined && !annotations.readOnlyHint;
}

export interface RegisterToolsOptions {
  /** Omit every write/delete tool. Defaults to the TIMETREE_READ_ONLY environment variable. */
  readOnly?: boolean;
}

export function registerTools(apiClient: TimeTreeAPIClient, options: RegisterToolsOptions = {}) {
  const readOnly = options.readOnly ?? isReadOnlyMode();
  const tools = allTools(apiClient).map((tool) => ({
    ...tool,
    annotations: TOOL_ANNOTATIONS[tool.name],
  }));
  return readOnly ? tools.filter((tool) => !isWriteTool(tool.name)) : tools;
}

function allTools(apiClient: TimeTreeAPIClient) {
  return [
    createListCalendarsTool(apiClient),
    createGetEventsTool(apiClient),
    createGetUpdatedEventsTool(apiClient),
    createCreateEventTool(apiClient),
    createUpdateEventTool(apiClient),
    createDeleteEventTool(apiClient),
    createListMemosTool(apiClient),
    createCreateMemoTool(apiClient),
    createUpdateMemoTool(apiClient),
    createDeleteMemoTool(apiClient),
    createAddEventCommentTool(apiClient),
    createListEventCommentsTool(apiClient),
    createUpdateEventCommentTool(apiClient),
    createDeleteEventCommentTool(apiClient),
    createGetCalendarLabelsTool(apiClient),
    createUpdateCalendarLabelsTool(apiClient),
    createGetCalendarMembersTool(apiClient),
    createGetCalendarVirtualMembersTool(apiClient),
  ];
}
