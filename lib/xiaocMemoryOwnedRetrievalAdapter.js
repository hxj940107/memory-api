import { associationShadow } from "./memoryAssociationShadow.js"
import { evaluateContextCandidates } from "./contextEligibility.js"
import { isXiaoCMemorySemanticRetrievalEnabled, XIAOC_MEMORY_EMBEDDING_IDENTITY } from "./aiConfig.js"
import { consumeMemoryContextBudget, createMemoryContextBudget } from "./memoryContextGateway.js"
import { buildXiaoCMemoryQueryPlan } from "./xiaocMemoryQueryPlan.js"
import { XiaoCMemoryDbRetrievalRepository } from "./xiaocMemoryDbRepository.js"
import {
  XIAOC_MEMORY_RETRIEVAL_POLICY,
  retrieveXiaoCMemoriesOffline,
} from "./xiaocMemoryRanking.js"

function compactOwnedMemoryForBudget(candidate, maxChars) {
  const content = String(candidate?.content || "").trim()
  const bounded = Math.max(0, Number(maxChars) || 0)
  if (!content || bounded <= 0 || content.length <= bounded) return null
  const firstCompleteSentence = content.match(/[^。！？!?\n]+[。！？!?]+/u)?.[0]?.trim()
  if (firstCompleteSentence && firstCompleteSentence.length <= bounded) {
    return { content: firstCompleteSentence, representation: "compact_complete_sentence" }
  }
  const firstCompleteLine = content.split(/\r?\n/u).map(line => line.trim()).find(Boolean)
  if (firstCompleteLine && firstCompleteLine.length <= bounded) {
    return { content: firstCompleteLine, representation: "compact_complete_line" }
  }
  return null
}

function ownedRepository(repository, contentById, excludedMemoryIds = []) {
  const excluded = new Set((excludedMemoryIds || []).map(String).filter(Boolean))
  const allowed = row => {
    const memory = row?.memory || row
    if (excluded.has(String(memory?.id || memory?.memory_id || ""))) return false
    return memory.origin_system === "xiaoc_native" || (
      memory.origin_system === "ombre_legacy" && memory.lifecycle_status === "active"
      && memory.provenance_status === "legacy_unverified" && memory.retrieval_tier === "low_authority"
      && memory.authority_tier === "legacy_limited"
    )
  }
  const remember = row => {
    const memory = row?.memory || row
    contentById.set(String(memory.id || memory.memory_id), String(memory.canonical_content || ""))
    return row
  }
  return {
    async listLexicalCandidates(args) {
      const rows = await repository.listLexicalCandidates(args)
      return rows.filter(allowed).map(remember)
    },
    async listSemanticCandidates(args) {
      if (typeof repository.listSemanticCandidates !== "function") return []
      return (await repository.listSemanticCandidates(args)).filter(allowed).map(remember)
    },
    async listRelations(args) {
      return typeof repository.listRelations === "function" ? repository.listRelations(args) : []
    },
  }
}

function safePromptCandidate(result, contentById) {
  const content = contentById.get(String(result.memory_id)) || ""
  const trustedNative = result.authority_tier === "native_verified"
    && result.provenance_status === "verified_user"
  const approvedLegacy = result.authority_tier === "legacy_limited"
    && result.provenance_status === "legacy_unverified"
    && result.retrieval_tier === "low_authority"
  if (!content || result.lifecycle_status !== "active" || (!trustedNative && !approvedLegacy)) return null
  return {
    content,
    memoryId: result.memory_id,
    candidateId: `xiaoc-owned-${result.memory_id}`,
    source: approvedLegacy ? "xiaoc_owned_legacy_limited" : "xiaoc_owned_native",
    semanticRelevance: result.relevance_score,
    retrievalScore: result.hybrid_score,
  }
}

export async function retrieveOwnedMemoryPromptCandidatesShadow({
  client,
  repository = null,
  userId,
  query,
  retrievalTime = new Date().toISOString(),
  context = {},
  memoryBudget = null,
  maxChars = Infinity,
  excludedMemoryIds = [],
  shadowOnly = true,
  env = process.env,
  embeddingProvider = null,
} = {}) {
  const contentById = new Map()
  const source = repository || new XiaoCMemoryDbRetrievalRepository(client, {
    retrievalMode: "normal_current",
    retrievalTime,
  })
  const semanticEnabled = isXiaoCMemorySemanticRetrievalEnabled(env) && embeddingProvider
  const queryPlan = buildXiaoCMemoryQueryPlan(query)
  let queryEmbedding = null
  let embeddingErrorCode = null
  if (semanticEnabled && queryPlan.should_retrieve) {
    try { [queryEmbedding] = await embeddingProvider.embed([queryPlan.retrieval_query], { purpose: "memory_embedding_query" }) } catch (error) {
      embeddingErrorCode = String(error?.code || error?.message || "QUERY_EMBEDDING_FAILED").split(":")[0].slice(0, 80)
    }
  }
  const retrieval = await retrieveXiaoCMemoriesOffline({
    repository: ownedRepository(source, contentById, excludedMemoryIds),
    userId,
    query,
    retrievalTime,
    mode: "normal_current",
    explicitRecall: false,
    topK: XIAOC_MEMORY_RETRIEVAL_POLICY.maximumTopK,
    queryEmbedding,
    embeddingIdentity: queryEmbedding ? XIAOC_MEMORY_EMBEDDING_IDENTITY : null,
    channelMode: queryEmbedding ? "hybrid" : "lexical_only",
  })
  const rankedPool = Array.isArray(retrieval.selection_pool) ? retrieval.selection_pool : retrieval.results
  const candidates = rankedPool.map(result => safePromptCandidate(result, contentById)).filter(Boolean)
  const remainingChars = memoryBudget
    ? Math.max(0, Number(memoryBudget.remainingChars) || 0)
    : Math.max(0, Number(maxChars) || 0)
  const shadowBudget = createMemoryContextBudget(remainingChars)
  const gateway = evaluateContextCandidates(candidates, context, {
    maxChars: shadowBudget.remainingChars,
    minimumRelevance: null,
    compactForBudget: compactOwnedMemoryForBudget,
  })
  const promptReadyCandidates = gateway.injected
  consumeMemoryContextBudget(shadowBudget, promptReadyCandidates.map(item => item.content))
  if (!shadowOnly) {
    consumeMemoryContextBudget(memoryBudget, promptReadyCandidates.map(item => item.content))
  }
  const readyIds = new Set(promptReadyCandidates.map(item => item.candidateId))
  const rankingByMemoryId = new Map(
    (retrieval.trace?.ranking_decisions || []).map(item => [String(item.memory_id), item])
  )
  const diagnostics = gateway.diagnostics.map(item => ({
    ...item,
    would_be_prompt_ready: readyIds.has(item.candidate_id),
    eligible_for_prompt: shadowOnly ? false : item.eligible_for_prompt,
    injected: shadowOnly ? false : readyIds.has(item.candidate_id),
  }))
  const association = await associationShadow({client,userId,queryEmbedding,
    identity:XIAOC_MEMORY_EMBEDDING_IDENTITY,excludedMemoryIds,
    normalIds:candidates.map(c=>c.memoryId),context,retrievalTime,env})
  return {
    retrieval,
    promptReadyCandidates,
    diagnostics,
    telemetry: {
      association_shadow: association,
      retrieved_count: retrieval.trace?.raw_candidate_count || 0,
      discovered_candidate_count: retrieval.trace?.discovered_candidate_count || retrieval.trace?.raw_candidate_count || 0,
      eligibility_rejected_count: retrieval.trace?.eligibility_rejected_count || 0,
      eligibility_rejected_reasons: retrieval.trace?.reason_code_counts || {},
      ranked_pool_count: rankedPool.length,
      selected_count: candidates.length,
      prompt_ready_count: promptReadyCandidates.length,
      suppressed_count: diagnostics.filter(item => !item.would_be_prompt_ready).length,
      used_chars: promptReadyCandidates.reduce((sum, item) => sum + item.content.length, 0),
      remaining_budget_chars: shadowBudget.remainingChars,
      channel_mode: queryEmbedding ? "HYBRID" : "LEXICAL_ONLY",
      requested_channel_mode: semanticEnabled ? "HYBRID" : "LEXICAL_ONLY",
      degradation_mode: retrieval.trace?.degradation_mode || "LEXICAL_ONLY",
      semantic_error_code: embeddingErrorCode || retrieval.trace?.semantic_error_code || null,
      injected: !shadowOnly && promptReadyCandidates.length > 0,
      injected_candidates: promptReadyCandidates.map(item => {
        const ranked = rankingByMemoryId.get(String(item.memoryId))
        return {
          memory_id: item.memoryId,
          rank: ranked?.rank ?? null,
          signal_mode: ranked?.component_scores?.semantic === null
            ? "lexical_only"
            : ranked?.component_scores?.lexical > 0 ? "hybrid" : "semantic_only",
          lexical_score: ranked?.component_scores?.lexical ?? null,
          semantic_score: ranked?.component_scores?.semantic ?? null,
          relevance_score: ranked?.component_scores?.relevance ?? null,
          final_score: ranked?.hybrid_score ?? null,
        }
      }),
      trace: {
        candidates: (retrieval.trace?.ranking_decisions || []).map((item, index) => ({
          memory_id: item.memory_id, channel: item.component_scores?.semantic === null ? "lexical" : item.component_scores?.lexical > 0 ? "hybrid" : "semantic",
          rank: index + 1,
          lexical_score: item.component_scores?.lexical ?? null,
          semantic_score: item.component_scores?.semantic ?? null,
          relevance_score: item.component_scores?.relevance ?? null,
          final_score: item.hybrid_score,
          stage: "ranked",
          reason_codes: item.reason_codes || [],
        })),
        suppressed: (retrieval.trace?.suppressed_candidates || []).map(item => ({ memory_id: item.memory_id, stage: "eligibility_or_relation", reason_codes: item.reason_codes })),
        gateway: diagnostics.map(item => ({ memory_id: item.memory_id, stage: item.injected ? "injected" : "gateway_suppressed", suppression_reason: item.suppression_reason })),
      },
    },
  }
}
