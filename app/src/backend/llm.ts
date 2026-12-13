import { chat, list } from '@forge/llm';
import { sql } from '@forge/sql';
import { LLM_SYSTEM, parseLlmJson, reconcile, requirementText, type LlmExtraction, type Reconciled } from '../core/llmVerify';
import type { AdDocument, ComplianceRequirement } from '../core';

/**
 * Forge LLM (Claude) as a constrained SECOND extractor of compliance times.
 * - Input: only the public AD requirement paragraphs.
 * - Output: JSON with exact quotes; verified deterministically (core/llmVerify).
 * - Every call is logged (tokens, credits, USD upper bound) in SQL table llm_calls;
 *   a hard budget stops calls once the USD upper bound reaches LLM_BUDGET_USD.
 */

export const LLM_BUDGET_USD = 10;
// Conservative USD upper bound per million tokens (public list price for the Sonnet class).
const USD_IN = 3, USD_OUT = 15;

export const LLM_MIGRATION: [string, string] = ['v009_llm_calls', `CREATE TABLE IF NOT EXISTS llm_calls (
  id BIGINT PRIMARY KEY AUTO_INCREMENT, ad_number VARCHAR(20), purpose VARCHAR(20), model VARCHAR(80),
  input_tokens INT, output_tokens INT, credits DOUBLE, usd_upper DOUBLE, ok TINYINT, created_at BIGINT)`];
export const LLM_RESULT_MIGRATION: [string, string] = ['v010_ads_llm', `ALTER TABLE ads ADD COLUMN llm_json MEDIUMTEXT`];

export async function spentUsd(): Promise<number> {
  const r = await sql.prepare<{ s: number | null }>('SELECT SUM(usd_upper) AS s FROM llm_calls').execute();
  return Number(r.rows[0]?.s ?? 0);
}

async function pickModel(): Promise<{ model: string; inPrice: number; outPrice: number }> {
  const models = (await list()).models.filter((m) => m.status === 'active');
  const m = models.find((x) => x.class === 'sonnet') ?? models.find((x) => x.class === 'haiku') ?? models[0];
  if (!m) throw new Error('No Forge LLM model available');
  return { model: m.model, inPrice: m.pricing.inputCreditsPerMillionTokens, outPrice: m.pricing.outputCreditsPerMillionTokens };
}

export interface CrossCheck { extraction?: LlmExtraction; reconciled: Reconciled[]; model?: string; error?: string }

/** LLM calls are opt-in per Forge environment: `forge variables set -e <env> ADS_LLM on`. */
export const llmEnabled = () => process.env.ADS_LLM === 'on';

export async function crossCheck(ad: AdDocument, parserReqs: ComplianceRequirement[], purpose: 'import' | 'eval'): Promise<CrossCheck> {
  if (!llmEnabled()) return { reconciled: [], error: 'AI cross-check is not enabled in this environment' };
  if ((await spentUsd()) >= LLM_BUDGET_USD) return { reconciled: reconcile(ad, parserReqs, undefined), error: 'LLM budget reached' };
  const text = requirementText(ad);
  if (!text.trim()) return { reconciled: [] };
  const { model, inPrice, outPrice } = await pickModel();
  let ok = 0, inTok = 0, outTok = 0;
  try {
    const res = await chat({
      model,
      temperature: 0,
      max_completion_tokens: 2500,
      messages: [
        { role: 'system', content: LLM_SYSTEM },
        { role: 'user', content: `AD ${ad.adNumber}. Requirement paragraphs:\n\n${text}` },
      ],
    });
    inTok = res.usage?.input_tokens ?? 0;
    outTok = res.usage?.output_tokens ?? 0;
    const content = res.choices[0]?.message.content;
    const out = typeof content === 'string' ? content : (content ?? []).map((p) => ('text' in p ? p.text : '')).join('');
    const extraction = parseLlmJson(out);
    ok = extraction ? 1 : 0;
    return { extraction, reconciled: reconcile(ad, parserReqs, extraction), model, error: extraction ? undefined : 'LLM returned no parsable JSON' };
  } catch (e) {
    return { reconciled: reconcile(ad, parserReqs, undefined), model, error: (e as Error).message };
  } finally {
    const credits = (inTok * inPrice + outTok * outPrice) / 1e6;
    const usd = (inTok * USD_IN + outTok * USD_OUT) / 1e6;
    await sql.prepare('INSERT INTO llm_calls (ad_number, purpose, model, input_tokens, output_tokens, credits, usd_upper, ok, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bindParams(ad.adNumber, purpose, model, inTok, outTok, credits, usd, ok, Date.now()).execute();
  }
}

export async function saveCrossCheck(adNumber: string, c: CrossCheck): Promise<void> {
  await sql.prepare('UPDATE ads SET llm_json = ? WHERE ad_number = ?').bindParams(JSON.stringify({ reconciled: c.reconciled, model: c.model, error: c.error, at: Date.now() }), adNumber).execute();
}

export async function getCrossCheck(adNumber: string): Promise<{ reconciled: Reconciled[]; model?: string; error?: string } | undefined> {
  const r = await sql.prepare<{ llm_json: string | null }>('SELECT llm_json FROM ads WHERE ad_number = ?').bindParams(adNumber).execute();
  const j = r.rows[0]?.llm_json;
  return j ? JSON.parse(j) : undefined;
}

export async function llmUsage(): Promise<{ calls: number; inputTokens: number; outputTokens: number; credits: number; usdUpper: number; budgetUsd: number }> {
  const r = await sql.prepare<{ c: number; i: number; o: number; cr: number; u: number }>('SELECT COUNT(*) AS c, SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(credits) AS cr, SUM(usd_upper) AS u FROM llm_calls').execute();
  const x = r.rows[0];
  return { calls: Number(x?.c ?? 0), inputTokens: Number(x?.i ?? 0), outputTokens: Number(x?.o ?? 0), credits: Number(x?.cr ?? 0), usdUpper: Number(x?.u ?? 0), budgetUsd: LLM_BUDGET_USD };
}
