import * as searchQueryParser from 'search-query-parser';
import Fuse from 'fuse.js';

export const SPECIAL_SEARCH_KEYWORDS = [
  'email',
  'socio',
  'empresa',
  'razao',
  'fantasia',
  'cnpj',
  'uf',
  'cidade',
  'bairro',
  'cnae',
  'contador',
] as const;

export type SpecialSearchKeyword = (typeof SPECIAL_SEARCH_KEYWORDS)[number];

export interface SearchOperatorToken {
  keyword: SpecialSearchKeyword;
  value: string;
}

export interface ParsedStructuredSearch {
  raw: string;
  freeText: string;
  tokens: SearchOperatorToken[];
  emails: string[];
  socios: string[];
  empresas: string[];
  fantasias: string[];
  cnpjs: string[];
  ufs: string[];
  cidades: string[];
  bairros: string[];
  cnaes: string[];
  contadores: string[];
  hasSpecialOperators: boolean;
}

const MULTI_WORD_OPERATORS = new Set<string>([
  'socio',
  'empresa',
  'razao',
  'fantasia',
  'cidade',
  'bairro',
  'contador',
]);

/**
 * Interpreta consultas estruturadas estilo Gmail/GitHub via `search-query-parser`,
 * suportando operadores especiais combinados (`socio:marcia aparecida email:@notorium.com.br`,
 * `empresa:notorium uf:mg`, `cnae:6319`, etc.) com ou sem aspas.
 */
export function parseStructuredSearch(rawQuery: string): ParsedStructuredSearch {
  const raw = (rawQuery || '').trim();
  const empty: ParsedStructuredSearch = {
    raw,
    freeText: '',
    tokens: [],
    emails: [],
    socios: [],
    empresas: [],
    fantasias: [],
    cnpjs: [],
    ufs: [],
    cidades: [],
    bairros: [],
    cnaes: [],
    contadores: [],
    hasSpecialOperators: false,
  };
  if (!raw) return empty;

  const parsed = searchQueryParser.parse(raw, {
    keywords: [...SPECIAL_SEARCH_KEYWORDS],
    tokenize: true,
    alwaysArray: true,
  }) as {
    offsets?: Array<{
      keyword?: string;
      value?: string;
      text?: string;
      offsetStart: number;
      offsetEnd: number;
    }>;
  };

  const offsets = Array.isArray(parsed?.offsets) ? parsed.offsets : [];
  const tokens: SearchOperatorToken[] = [];
  const freeParts: string[] = [];

  for (const item of offsets) {
    if (item.keyword && typeof item.value === 'string') {
      const kw = item.keyword.toLowerCase() as SpecialSearchKeyword;
      const val = item.value.trim();
      if (val) {
        tokens.push({ keyword: kw, value: val });
      }
    } else if (typeof item.text === 'string' && item.text.trim()) {
      const piece = item.text.trim();
      const prev = tokens[tokens.length - 1];
      // Se o usuário digitou `socio:marcia aparecida email:@notorium.com.br` sem aspas,
      // anexa palavras soltas seguintes ao operador de nome imediatamente anterior.
      if (prev && MULTI_WORD_OPERATORS.has(prev.keyword)) {
        prev.value = `${prev.value} ${piece}`.trim();
      } else {
        freeParts.push(piece);
      }
    }
  }

  const result: ParsedStructuredSearch = {
    ...empty,
    freeText: freeParts.join(' ').trim(),
    tokens,
    hasSpecialOperators: tokens.length > 0,
  };

  for (const tok of tokens) {
    switch (tok.keyword) {
      case 'email':
        result.emails.push(tok.value.toLowerCase());
        break;
      case 'socio':
        result.socios.push(tok.value);
        break;
      case 'empresa':
      case 'razao':
        result.empresas.push(tok.value);
        break;
      case 'fantasia':
        result.fantasias.push(tok.value);
        break;
      case 'cnpj':
        result.cnpjs.push(tok.value.replace(/\D/g, ''));
        break;
      case 'uf':
        result.ufs.push(tok.value.toUpperCase());
        break;
      case 'cidade':
        result.cidades.push(tok.value);
        break;
      case 'bairro':
        result.bairros.push(tok.value);
        break;
      case 'cnae':
        result.cnaes.push(tok.value);
        break;
      case 'contador':
        result.contadores.push(tok.value);
        break;
    }
  }

  return result;
}

/**
 * Converte texto livre ou domínio de e-mail (ex: "@notorium.com.br", "Márcia Aparecida")
 * em expressão FTS5 segura com prefix matching em cada token.
 */
export function buildSafeFtsQuery(raw: string, maxPrefixLen?: number): string {
  const normalized = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return '';
  const tokens = normalized
    .split(/\s+/)
    .filter((t) => t.length >= 2 || normalized.length < 2)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens
    .map((t) => {
      const sliced = maxPrefixLen && t.length > maxPrefixLen ? t.slice(0, maxPrefixLen) : t;
      return `"${sliced.replace(/"/g, '')}"*`;
    })
    .join(' ');
}

const EMAIL_TLD_STOPWORDS = new Set([
  'com',
  'br',
  'net',
  'org',
  'gov',
  'edu',
  'ind',
  'adv',
  'cnt',
  'med',
  'eng',
  'inf',
  'app',
  'io',
]);

/**
 * Gera expressão FTS5 ultrarrápida para consultas de e-mail (`email:@notorium.com.br`),
 * removendo TLDs de altíssima frequência (`com`, `br`) da busca FTS5 quando há um domínio
 * específico (`notorium`), evitando varrer listas invertidas de 12M+ ocorrências.
 * A validação exata do sufixo `.com.br` continua sendo aplicada em memória/Fuse.js.
 */
export function buildEmailFtsQuery(raw: string): string {
  const normalized = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return '';
  const allTokens = normalized.split(/\s+/).filter((t) => t.length >= 2);
  if (allTokens.length === 0) return '';
  const specific = allTokens.filter((t) => !EMAIL_TLD_STOPWORDS.has(t));
  const chosen = (specific.length > 0 ? specific : allTokens).slice(0, 6);
  return chosen.map((t) => `"${t.replace(/"/g, '')}"*`).join(' ');
}

/**
 * Gera expressão FTS5 relaxada (stem dos primeiros caracteres) para recuperação fuzzy
 * quando o usuário comete um erro de digitação (ex: `@notoriun.com.br` -> `"notor"*`,
 * `aparecdia` -> `"apar"*`) antes da reordenação fuzzy via `Fuse.js`.
 */
export function buildFuzzyStemFtsQuery(raw: string): string {
  const normalized = (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .toLowerCase();
  if (!normalized) return '';
  const tokens = normalized
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !['com', 'br', 'net', 'org', 'gov', 'ltda'].includes(t));
  if (tokens.length === 0) return buildSafeFtsQuery(raw);
  const longest = [...tokens].sort((a, b) => b.length - a.length).slice(0, 2);
  return longest
    .map((t) => {
      const stemLen = Math.max(3, Math.min(5, t.length - 1));
      return `"${t.slice(0, stemLen)}"*`;
    })
    .join(' ');
}

/**
 * Reordena e filtra candidatos recuperados do SQLite/PostgreSQL utilizando `Fuse.js`
 * para busca fuzzy tolerante a typos e correspondência de sufixos (ex: `@notorium.com.br`).
 */
export function fuzzyRankItems<T>(
  items: T[],
  query: string,
  keys: Array<string | { name: string; weight: number }>,
  threshold = 0.4,
): T[] {
  const cleanQuery = (query || '').trim();
  if (!cleanQuery || items.length === 0) return items;

  const fuse = new Fuse(items, {
    keys,
    threshold,
    ignoreLocation: true,
    includeScore: true,
    minMatchCharLength: 2,
  });

  const hits = fuse.search(cleanQuery);
  return hits.map((h) => h.item);
}
