import { FINANCE_ASSISTANT_SYSTEM_PROMPT } from './finance-assistant-role'

export const MAX_CHAT_MESSAGE_LENGTH = 4000

type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string }

export function buildBusinessMessages(message: string, history: unknown): ChatMessage[] {
  const cleanHistory: ChatMessage[] = Array.isArray(history)
    ? history.filter((entry) => entry && (entry.role === 'user' || entry.role === 'assistant') && typeof entry.content === 'string')
      .slice(-8).map((entry) => ({ role: entry.role, content: entry.content.slice(0, MAX_CHAT_MESSAGE_LENGTH) }))
    : []
  return [
    { role: 'system', content: FINANCE_ASSISTANT_SYSTEM_PROMPT },
    ...cleanHistory,
    { role: 'user', content: message.slice(0, MAX_CHAT_MESSAGE_LENGTH) },
  ]
}

export async function requestBusinessReply(message: string, history: unknown): Promise<string> {
  const apiKey = process.env.GROQ_API_KEY?.trim()
  if (!apiKey) throw new Error('KI-Dienst nicht konfiguriert')
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile',
      messages: buildBusinessMessages(message, history),
      temperature: 0.2,
      max_tokens: 700,
    }),
    signal: AbortSignal.timeout(25000),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error('KI-Dienst nicht verfügbar')
  const data = await response.json()
  const reply = data?.choices?.[0]?.message?.content
  if (typeof reply !== 'string' || !reply.trim()) throw new Error('Keine Antwort des KI-Dienstes')
  return reply.trim()
}
