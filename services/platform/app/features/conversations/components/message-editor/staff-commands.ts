/**
 * Staff slash commands and quick-insert snippets for the Inbox composer.
 * Kept frontend-only so staff can drop integration markers (e.g. Activ CSAT)
 * with a single `/` keystroke or toolbar click.
 */

export const CSAT_SNIPPET =
  'Please rate your support experience below:\n[[activ:csat]]';

export interface StaffCommand {
  readonly id: 'csat';
  readonly trigger: '/csat';
  readonly labelKey: 'editor.staffCommands.csatLabel';
  readonly descriptionKey: 'editor.staffCommands.csatDescription';
  readonly snippet: string;
}

export const STAFF_COMMANDS: readonly StaffCommand[] = [
  {
    id: 'csat',
    trigger: '/csat',
    labelKey: 'editor.staffCommands.csatLabel',
    descriptionKey: 'editor.staffCommands.csatDescription',
    snippet: CSAT_SNIPPET,
  },
];

const TRAILING_SLASH_RE = /(?:^|\s)(\/[a-z-]*)$/i;
const STRIP_TRAILING_SLASH_RE = /(?:^|\s)\/[a-z-]*$/i;

/**
 * Returns the lowercase `/...` token when the composer text ends with a slash
 * token that matches at least one {@link StaffCommand}, else `null`.
 */
export function matchStaffCommandQuery(markdown: string): string | null {
  const match = TRAILING_SLASH_RE.exec(markdown.trimEnd());
  const rawToken = match?.[1];
  if (!rawToken) return null;
  const query = rawToken.toLowerCase();
  const hasMatch = STAFF_COMMANDS.some((command) =>
    command.trigger.startsWith(query),
  );
  return hasMatch ? query : null;
}

/**
 * Filters {@link STAFF_COMMANDS} for an active slash query (e.g. `/` or `/cs`).
 */
export function filterStaffCommands(
  query: string | null,
): readonly StaffCommand[] {
  if (!query) return [];
  const normalized = query.toLowerCase();
  return STAFF_COMMANDS.filter((command) =>
    command.trigger.startsWith(normalized),
  );
}

/**
 * Strips any trailing slash token from `currentMarkdown` and appends `snippet`
 * separated by a blank line.
 */
export function insertStaffSnippet(
  currentMarkdown: string,
  snippet: string,
): string {
  const stripped = currentMarkdown
    .trimEnd()
    .replace(STRIP_TRAILING_SLASH_RE, '')
    .trimEnd();
  return stripped ? `${stripped}\n\n${snippet}` : snippet;
}
