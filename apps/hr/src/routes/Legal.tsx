import { LEGAL_DOCUMENTS, LegalDocument, type LegalDocumentKind } from "@rueisiang/ui/legal";
import { usePageTitle } from "../shell/usePageTitle.js";

export function Legal({ kind }: { kind: LegalDocumentKind }) {
  usePageTitle(LEGAL_DOCUMENTS[kind].title);
  return <LegalDocument kind={kind} />;
}
