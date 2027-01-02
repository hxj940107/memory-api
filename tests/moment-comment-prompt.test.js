import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { buildMomentCommentPrompt } from '../lib/momentCommentPrompt.js'
test('both comment paths preserve the full persona with contextual public expression rules, no examples',()=>{
 const persona='PERSONA_FIXTURE_UNABRIDGED'
 for(const reply of [true,false]) {
  const prompt=buildMomentCommentPrompt(persona,{reply})
  assert.ok(prompt.startsWith(persona))
  assert.match(prompt,/公开可见/)
  assert.match(prompt,/不编造画面/)
  assert.match(prompt,/亲昵、幽默、关心或直白感情可以自然出现/)
  assert.doesNotMatch(prompt,/好的例子|不好的例子|不要主动输出|6 到 28/)
 }
 const source=fs.readFileSync('api/memory.js','utf8')
 assert.ok(source.includes('content: buildMomentCommentPrompt(systemPrompt, { reply: true })'))
 assert.ok(source.includes('content: buildMomentCommentPrompt(systemPrompt),'))
})

test('a Moments reply uses the post and exact reply target, then attaches to the new comment', async () => {
  const source = fs.readFileSync('api/memory.js', 'utf8')
  const start = source.indexOf('async function createXiaoCReplyForMomentComment(')
  const end = source.indexOf('async function generateXiaoCCommentForUserMoment(', start)
  const cases = [
    {
      post: 'XiaoC 上架了！',
      target: { author_type: 'xiaoc', content: '好消息也有你一份功劳。' },
      comment: '这是我做的诶！',
      context: '朋友圈原帖（小C）：\nXiaoC 上架了！\n\n小天使回复的评论（小C）：\n好消息也有你一份功劳。\n\n小天使刚刚说：\n这是我做的诶！',
      reply: '对，是你做的。'
    },
    {
      post: '中午的榴莲吐司要出炉了。',
      target: null,
      comment: '但你配的图是芋泥，呆子。',
      context: '朋友圈原帖（小C）：\n中午的榴莲吐司要出炉了。\n\n小天使刚刚说：\n但你配的图是芋泥，呆子。',
      reply: '对，我配错图了。'
    },
    {
      post: '刚烤好的吐司。',
      target: { author_type: 'xiaoc', content: '我只吃一片。' },
      comment: '我看见你拿第二片了。',
      context: '朋友圈原帖（小C）：\n刚烤好的吐司。\n\n小天使回复的评论（小C）：\n我只吃一片。\n\n小天使刚刚说：\n我看见你拿第二片了。',
      reply: '被你抓到了😂'
    }
  ]

  for (const { post, target, comment, context, reply } of cases) {
    const filters = []
    const tables = []
    let inserted
    let requests = 0
    const createReply = vm.runInNewContext(`${source.slice(start, end)}\ncreateXiaoCReplyForMomentComment`, {
      supabase: {
        from(table) {
          tables.push(table)
          return table === 'moment_entries' ? {
            select() { return this },
            eq(key, value) { filters.push([key, value]); return this },
            single: async () => ({ data: { author: '小C', text: post } })
          } : {
            insert(row) { inserted = row; return this },
            select() { return this },
            single: async () => ({ data: inserted })
          }
        }
      },
      systemPrompt: '小C 人格',
      buildMomentCommentPrompt,
      trimText: (value, max) => value.slice(0, max),
      callSmallLLM: async (messages, options) => {
        requests++
        assert.match(messages[0].content, /你是小C，继续这段朋友圈对话。/)
        assert.equal(messages[1].content, context)
        assert.equal(options.requestPurpose, 'moment_comment_reply')
        return reply
      },
      cleanMomentReply: value => value,
      isBadMomentReplyTone: () => false,
      normalizeMomentComment: row => row
    })

    const result = await createReply({
      user_id: 'owner',
      moment_id: 'moment',
      userComment: { id: 'new-comment', content: comment },
      replyTarget: target
    })
    assert.deepEqual(tables, ['moment_entries', 'moment_comments'])
    assert.deepEqual(filters, [['user_id', 'owner'], ['id', 'moment']])
    assert.equal(requests, 1)
    assert.equal(result.parent_id, 'new-comment')
    assert.equal(result.content, reply)
  }
})

test('postprocessing no longer strips laughter, warmth or emoji but rejects system perspective',()=>{
 const source=fs.readFileSync('api/memory.js','utf8')
 const helpers=source.slice(source.indexOf('function cleanMomentReply('),source.indexOf('async function createXiaoCReplyForMomentComment('))
 const {clean,bad}=vm.runInNewContext(`${helpers}\n({clean:cleanMomentReply,bad:isBadMomentReplyTone})`,{trimText:(v,n)=>v.slice(0,n)})
 for(const text of ['哈哈，我喜欢这张😂','看着就开心。','你分析得还挺认真。']) {
  assert.equal(clean(text),text)
  assert.equal(bad(text),false)
 }
 assert.equal(bad('作为评论区回复，我认为'),true)
})
