import type { DocumentRecord } from "./wacz.ts";

const errorTitle = new RegExp(
  [
    String.raw`\b(page|file|document|item|site|object)s? (was |is )?not found\b`,
    String.raw`\b(cannot|could not) be found\b`,
    String.raw`^404\b|\b404 error\b|\berror 404\b`,
    String.raw`^(contact us )?error( on contact form)?\s*([|:–-]|$)|\berror page\b|\bthanks for (the )?error report\b`,
    String.raw`\bhas been removed\b|^page has moved$`
  ].join("|"),
  "i"
);

const errorOpening =
  /^(not found the requested url|page not found|file not found|error page|we can['’]t find the page|the requested (item|page|file|document) (was not found|could not be found))/i;

// Only trusted on short pages, where the notice is the whole page rather than one sentence of many
const shortPageNotice = new RegExp(
  [
    String.raw`\b(page|file|document|resource|information|content|site|area)\b[^.]{0,60}\b(was not found|could not be found|cannot be found|doesn['’]t exist|does not exist|no longer exists|has been removed|has (been updated and )?moved)\b`,
    String.raw`\bmoved to:? (https?:|www\.)|\byou are (now )?being redirected\b|\byou should have been directed\b|\bwill take you to the new\b`,
    String.raw`\byou will be (automatically )?redirected\b|\bwill (automatically )?redirect\b|\bhas changed locations?\b|\bthis page will take you to\b`,
    String.raw`\berror ?404\b|\bsomething went wrong\b|\bcould not (submit|process) the form\b`
  ].join("|"),
  "i"
);
const shortPageChars = 1500;
const emptyPageChars = 20;

/** Pages with no content of their own: missing-page errors, moved and redirect notices, form errors, and empty pages */
export function isErrorPage(document: Pick<DocumentRecord, "type" | "title" | "text">): boolean {
  if (document.type !== "HTML") return false;
  if (document.text.trim().length < emptyPageChars) return true;
  const opening = document.text.slice(0, 250).replace(/^(you are here: )?(epa home\s*)?/i, "");
  if (errorTitle.test(document.title.trim()) || errorOpening.test(opening)) return true;
  return document.text.length < shortPageChars && shortPageNotice.test(opening);
}
