import { assertImageCreationSource } from "./sharedAlbumChat.js"

const issued = new WeakSet()

// The main chat model interprets consent. The server verifies its evidence
// against the actual turn, never against a summary, attachment or recalled chat.
export function authorizeChatImage({ decision, currentMessage, previousAssistant, sourceMode }) {
  if (sourceMode !== "ordinary" || !["generate", "edit"].includes(decision?.mode)) return null
  if (!isExactExcerpt(currentMessage, decision.userEvidence)) return null
  if (decision.intent === "confirmation") {
    if (!isExactExcerpt(previousAssistant, decision.proposalEvidence)) return null
  } else if (decision.intent !== "request") {
    return null
  }

  const authorization = Object.freeze({ mode: decision.mode })
  issued.add(authorization)
  return authorization
}

function isExactExcerpt(text, evidence) {
  if (typeof text !== "string" || typeof evidence !== "string") return false
  const quote = evidence.trim()
  return Boolean(quote && quote.length <= 600 && text.includes(quote))
}

export function consumeChatImageAuthorization(authorization, mode, sourceMode) {
  assertImageCreationSource(sourceMode)
  if (!authorization || authorization.mode !== mode || !issued.delete(authorization)) {
    throw Object.assign(new Error("Current-turn explicit image authorization required"), { code: "IMAGE_CREATION_NOT_AUTHORIZED" })
  }
}
