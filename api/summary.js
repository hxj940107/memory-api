import { commitConversationSummary } from "../lib/conversationPersistence.js";
import { APP_USER } from "../lib/aiConfig.js";
import { createClient } from "@supabase/supabase-js";
import { requireRequestIdentity } from "../lib/requestIdentity.js";

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

export default async function handler(req, res) {
  if (!await requireRequestIdentity(req, res)) return;
  try {
    const conversation_id =
      req.method === "GET"
        ? req.query.conversation_id
        : req.body.conversation_id;

    if (!conversation_id) {
      return res.status(400).json({
        error: "conversation_id required"
      });
    }

    if (req.method === "DELETE") {
      const committed = await commitConversationSummary(supabase, {
        userId: req.body.user_id ?? APP_USER.defaultUserId,
        conversationId: conversation_id,
        reset: true,
      })
      if (!committed) return res.status(404).json({ error: "Conversation not found" });

      return res.status(200).json({
        success: true
      });
    }

    if (req.method !== "GET") {
      return res.status(405).json({
        error: "Only GET or DELETE allowed"
      });
    }

    const { data, error } = await supabase
      .from("conversation_summary")
      .select("summary")
      .eq("conversation_id", conversation_id)
      .maybeSingle();

    if (error) {
      return res.status(500).json({
        error: "summary_request_failed"
      });
    }

    return res.status(200).json({
      summary: data?.summary || ""
    });

  } catch (err) {

    return res.status(500).json({
      error: "summary_request_failed"
    });

  }
}
