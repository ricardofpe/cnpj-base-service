import {
  BadRequestException,
  Inject,
  Injectable,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { DATABASE_ADAPTER } from "../../domain/ports/tokens";
import { DatabaseAdapterPort } from "../../domain/ports/database.port";
import { QueryCacheService } from "../../infrastructure/cache/query-cache.service";
import { randomUUID } from "node:crypto";
import { CnpjProspectingService } from "./cnpj-prospecting.service";
import { CnpjSearchFilter } from "../../domain/entities/cnpj.entity";

export const presenceStatuses = [
  "SITE",
  "SOCIAL",
  "MAPS",
  "NOT_FOUND",
  "UNVERIFIED",
] as const;
export type PresenceStatus = (typeof presenceStatuses)[number];
type SearchResult = { title?: string; url?: string; description?: string };
type Presence = {
  cnpj: string;
  status: PresenceStatus;
  url: string | null;
  checkedAt: string;
  source: string;
  channels?: Channels;
};
export const presenceChannels = [
  "SITE",
  "INSTAGRAM",
  "FACEBOOK",
  "TIKTOK",
  "LINKEDIN",
  "MAPS",
  "SOCIAL",
] as const;
type Channel = (typeof presenceChannels)[number];
type Channels = Partial<Record<Channel, string>>;

function channelFor(
  status: PresenceStatus,
  url: string | null,
): Channel | null {
  if (!url) return null;
  if (status === "SITE" || status === "MAPS") return status;
  if (status !== "SOCIAL") return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    for (const [domain, channel] of [
      ["instagram.com", "INSTAGRAM"],
      ["facebook.com", "FACEBOOK"],
      ["tiktok.com", "TIKTOK"],
      ["linkedin.com", "LINKEDIN"],
    ] as const) {
      if (host === domain || host.endsWith("." + domain)) return channel;
    }
  } catch {
     
  }
  return "SOCIAL";
}
type Company = {
  cnpj: string;
  razao_social: string;
  nome_fantasia: string | null;
  uf: string;
  cidade: string | null;
  correio_eletronico?: string | null;
};

function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const directoryDomains = [
  "aquicnpj.com",
  "b2bleads.com.br",
  "captario.com.br",
  "pesquisaempresas.com.br",
  "cnpj.biz",
  "cnpj.info",
  "econodata.com.br",
  "consultacnpj.com",
  "telelistas.net",
  "jusbrasil.com.br",
  "casadosdados.com.br",
  "cnpjja.com",
  "empresascnpj.com",
];

function isDirectoryHost(host: string) {
  const normalized = host.toLowerCase().replace(/^www\./, "");
  return directoryDomains.some(
    (domain) => normalized === domain || normalized.endsWith("." + domain),
  );
}

function isDirectoryUrl(value: string | null, title = "", description = "") {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (isDirectoryHost(url.hostname)) return true;
     
    let decodedUrl = url.href;
    try {
      decodedUrl = decodeURIComponent(decodedUrl);
    } catch {
       
    }
    if (
      /(?:^|\D)\d{14}(?:\D|$)|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/.test(decodedUrl)
    )
      return true;
    const path = decodedUrl.toLowerCase();
     
    if (
      /\/(?:novas[-_]empresas|empresas[-_]por[-_](?:estado|cidade|cnae)|listas?[-_]de[-_]empresas|base[-_]de[-_]empresas|consulta[-_]cnpj)(?:[/?#_-]|$)/.test(
        path,
      )
    )
      return true;
    const listingPath =
      /\/(empresa|empresas|cnpj|cadastro|consulta|consultas|ficha|dados-cadastrais)(\/|[-_])/.test(
        path,
      );
    const snippet = normalize(`${title} ${description}`);
    const directoryLanguage =
      /\b(consulta de cnpj|consultar cnpj|dados cadastrais|ficha cadastral|cadastro de empresas|lista de empresas|situacao cadastral)\b/.test(
        snippet,
      );
    return directoryLanguage && listingPath;
  } catch {
    return false;
  }
}

function mainDomainLabel(value: string) {
  const labels = new URL(value).hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .split(".");
  const suffixSize =
    labels.length >= 3 &&
    labels.at(-1) === "br" &&
    ["com", "net", "org", "edu", "gov", "ind", "emp"].includes(
      labels.at(-2) || "",
    )
      ? 2
      : 1;
  return (labels[labels.length - suffixSize - 1] || "").replace(
    /[^a-z0-9]/g,
    "",
  );
}

 
const genericDomainLabels = new Set([
  "software", "softwarebr", "tecnologia", "tecnologias", "sistemas", "sistema", "informatica",
  "servicos", "solucoes", "comercio", "empresa", "empresas", "consultoria", "contabilidade",
  "construcao", "transportes", "clinica", "farmacia", "restaurante", "loja", "lojas",
]);

function brandToken(name: string | null) {
  const first = normalize(name || "")
    .replace(/^\d+\s+/, "")
    .split(" ")[0];
  return first.length >= 7 &&
    ![
      "comercio", "servicos", "contabilidade", "organizacao", "escritorio",
      "industria", "associacao", "consultoria", "assessoria", "tecnologia",
      "solucoes", "negocios", "empreendimentos", "investimentos", "participacoes",
      "agropecuaria", "construcoes", "transportes", "logistica", "comunicacao",
       
      "gabriela", "vanessa", "jessica", "fernanda", "carolina",
      "rodrigo", "gustavo", "eduardo", "fernando", "leonardo",
      "anderson", "alexandre", "francisco",
       
      "pizzaria", "restaurante", "farmacia", "clinica",
      "hospital", "laboratorio", "dentista", "psicologa", "psicologo", "software",
      "advogado", "advogada", "instituto", "colegio", "academia",
    ].includes(first)
    ? first
    : "";
}

function distinctiveNameToken(name: string | null): string {
  const ignored = new Set(["comercio", "servicos", "contabilidade", "escritorio", "empresa", "administradora",
    "consultoria", "assessoria", "solucoes", "industria", "loja", "lojas", "emporio", "transportes",
    "construcao", "pizzaria", "restaurante", "clinica", "farmacia", "software", "tecnologia",
    "tecnologias", "sistemas", "informatica", "ltda", "eireli", "epp"]);
  return normalize(name || "").replace(/^\d+\s+/, "").split(" ")
    .find(word => word.length >= 5 && !ignored.has(word)) || "";
}

function matchesCompanyDomain(
  value: string,
  company: Pick<Company, "nome_fantasia" | "razao_social">,
) {
  try {
    const domain = mainDomainLabel(value);
    if (!domain || genericDomainLabels.has(domain)) return false;
    return [company.nome_fantasia, company.razao_social].some((name) => {
      if (!name) return false;
       
      const brand = brandToken(name);
      if (brand && domain === brand) return true;
      const distinctive = distinctiveNameToken(name);
      if (distinctive && (domain === distinctive || domain.startsWith(distinctive) && domain.length <= distinctive.length + 5)) return true;
      const compact = normalize(name).replace(/^\d+\s+/, "").replace(/ /g, "");
      if (domain.length >= 7 && compact.startsWith(domain)) return true;
      const words = normalize(name)
        .replace(/^\d+\s+/, "")
        .split(" ")
        .filter(
          (word) =>
            word.length >= 3 &&
            !["ltda", "eireli", "epp", "dos", "das", "para"].includes(word),
        );
      return (
        words.join("").length >= 5 &&
        words.every((word) => domain.includes(word))
      );
    });
  } catch {
    return false;
  }
}

 
export function siteFromCompanyEmail(company: Company): string | null {
  const email = company.correio_eletronico?.trim().toLowerCase();
  const match = email?.match(/^[^\s@,;]+@([a-z0-9.-]+\.[a-z]{2,})$/);
  if (!match) return null;
  const host = match[1];
  if (
    [
      "gmail.com",
      "hotmail.com",
      "hotmail.com.br",
      "outlook.com",
      "outlook.com.br",
      "yahoo.com",
      "yahoo.com.br",
      "live.com",
      "live.com.br",
      "icloud.com",
      "bol.com.br",
      "uol.com.br",
      "terra.com.br",
      "proton.me",
    ].some((domain) => host === domain || host.endsWith("." + domain))
  )
    return null;
  const url = `https://${host}/`;
  return !isDirectoryUrl(url) && matchesCompanyDomain(url, company)
    ? url
    : null;
}

 
 
 
export function classifyChannelsRelaxed(
  company: Company,
  results: SearchResult[],
  targetChannel: Channel,
): Channels {
  const channels: Channels = {};
  const name = normalize(company.nome_fantasia || company.razao_social)
    .replace(/^\d+\s+/, "").replace(/\b(ltda|eireli|epp|me|s a)\b/g, "").trim();
  const compact = name.replace(/ /g, "");
  const brand = distinctiveNameToken(company.nome_fantasia || company.razao_social);
  const socialHosts: Array<[string, Channel]> = [
    ["instagram.com", "INSTAGRAM"],
    ["facebook.com", "FACEBOOK"],
    ["tiktok.com", "TIKTOK"],
    ["linkedin.com", "LINKEDIN"],
  ];
  const mapHosts = ["maps.app.goo.gl", "maps.google.com", "maps.google.com.br"];
   
  const requiredHosts: Partial<Record<Channel, string[]>> = {
    INSTAGRAM: ["instagram.com"],
    FACEBOOK: ["facebook.com"],
    TIKTOK: ["tiktok.com"],
    LINKEDIN: ["linkedin.com"],
    MAPS: [
      "maps.app.goo.gl",
      "maps.google.com",
      "maps.google.com.br",
      "google.com",
      "goo.gl",
    ],
  };
  for (const result of results) {
    if (!result.url) continue;
    let url: URL;
    try {
      url = new URL(result.url);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    if (isDirectoryUrl(url.href, result.title, result.description)) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const isHost = (domain: string) =>
      host === domain || host.endsWith("." + domain);
     
    const allowed = requiredHosts[targetChannel];
    if (allowed && !allowed.some(isHost)) continue;
    const text = normalize([result.title, result.description, url.pathname].join(" "));
    const compactText = text.replace(/ /g, "");
    const nameEvidence = compact.length >= 5 && compactText.includes(compact);
    const brandEvidence = brand.length >= 7 && compactText.includes(brand);
    if (!nameEvidence && !brandEvidence) continue;
    if (targetChannel === "MAPS") {
      const isMap =
        mapHosts.some(isHost) ||
        ((isHost("google.com") || isHost("goo.gl")) &&
          url.pathname.startsWith("/maps"));
      if (isMap) {
        channels.MAPS = url.href;
        break;
      }
    } else {
      const social = socialHosts.find(([domain]) => isHost(domain));
      if (social) {
        const parts = url.pathname.toLowerCase().split("/").filter(Boolean);
        const handle = social[1] === "LINKEDIN" && parts[0] === "company" ? parts[1] || "" : parts[0] || "";
        if (
          [
            "p",
            "reel",
            "reels",
            "explore",
            "search",
            "share",
            "login",
            "accounts",
            "tv",
          ].includes(handle)
        )
          continue;
        if (handle) channels[social[1]] = url.href;
        break;
      }
    }
  }
  return channels;
}

 
export function classifyChannels(
  company: Company,
  results: SearchResult[],
): Channels {
  const name = normalize(company.nome_fantasia || company.razao_social)
    .replace(/^\d+\s+/, "")
    .replace(/\b(ltda|eireli|me|epp|s a)\b/g, "")
    .trim();
  const words = name.split(/\s+/).filter((word) => word.length >= 3);
  const channels: Channels = {};
  for (const result of results) {
    if (!result.url) continue;
    let url: URL;
    try {
      url = new URL(result.url);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(url.protocol)) continue;
    if (isDirectoryUrl(url.href, result.title, result.description)) continue;
    const text = normalize(
      [result.title, result.description, url.hostname, url.pathname].join(" "),
    );
    const rawText = [result.title, result.description, url.pathname].join(" ");
    const formattedCnpj = company.cnpj.replace(
      /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
      "$1.$2.$3/$4-$5",
    );
    const cnpjMatch =
      text.includes(company.cnpj) || rawText.includes(formattedCnpj);
    const nameMatch =
      words.length >= 2 && words.every((word) => text.includes(word));
    const locationMatch = Boolean(
      company.cidade &&
      normalize(company.cidade).length >= 3 &&
      text.includes(normalize(company.cidade)),
    );
    const brand = [company.nome_fantasia, company.razao_social]
      .map(brandToken)
      .find((token) => token && mainDomainLabel(url.href) === token);
    const domain = mainDomainLabel(url.href);
    const compactFullName = name.replace(/ /g, "");
    const domainNameMatch = domain.length >= 7 && compactFullName.startsWith(domain) &&
      normalize(result.title || "").replace(/ /g, "").includes(domain);
    const brandMatch = Boolean(
      (brand && normalize([result.title, result.description].join(" ")).includes(brand)) ||
      ([company.nome_fantasia, company.razao_social].some(name => {
        const token = distinctiveNameToken(name);
        return (locationMatch || token.length >= 7) && token && mainDomainLabel(url.href) === token &&
          normalize([result.title, result.description].join(" ")).includes(token);
      })) ||
      domainNameMatch ||
      (name.length >= 5 && domain === compactFullName && normalize(result.title || "").includes(name)),
    );
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    const isHost = (domain: string) =>
      host === domain || host.endsWith("." + domain);
    const socialHosts: Array<[string, Channel]> = [
      ["instagram.com", "INSTAGRAM"],
      ["facebook.com", "FACEBOOK"],
      ["tiktok.com", "TIKTOK"],
      ["linkedin.com", "LINKEDIN"],
    ];
    const social = socialHosts.find(([domain]) => isHost(domain));
    const pathParts = url.pathname.split("/").filter(Boolean);
    const handle = normalize((pathParts[0] === "company" ? pathParts[1] : pathParts[0]) || "").replace(
      / /g,
      "",
    );
    const compactName = words.join("");
    const handleMatch =
      (compactName.length >= 6 && handle.includes(compactName)) ||
      [company.nome_fantasia, company.razao_social]
        .map(distinctiveNameToken)
        .some((token) => token && handle.includes(token));
    if (
      !cnpjMatch &&
      !(nameMatch && locationMatch) &&
      !brandMatch &&
      !(social && handleMatch)
    )
      continue;
    if (social) {
      if (
        handle &&
        !["p", "reel", "reels", "explore", "search", "share", "login"].includes(
          handle,
        )
      )
        channels[social[1]] ||= url.href;
      continue;
    }
    if (
      isHost("maps.app.goo.gl") ||
      isHost("maps.google.com") ||
      isHost("maps.google.com.br") ||
      ((isHost("google.com") || isHost("google.com.br") || isHost("goo.gl")) &&
        url.pathname.startsWith("/maps"))
    ) {
      channels.MAPS ||= url.href;
      continue;
    }
    if (
      [
        "google.com",
        "cnpj.biz",
        "cnpj.info",
        "econodata.com.br",
        "consultacnpj.com",
        "linkedin.com",
        "reclameaqui.com.br",
        "youtube.com",
        "whatsapp.com",
        "wa.me",
        "telelistas.net",
        "jusbrasil.com.br",
        "casadosdados.com.br",
        "cnpjja.com",
        "empresascnpj.com",
      ].some(isHost)
    )
      continue;
    if (!matchesCompanyDomain(url.href, company)) continue;
    channels.SITE ||= url.href;
  }
  return channels;
}

function primaryPresence(channels: Channels): Pick<Presence, "status" | "url"> {
  if (channels.SITE) return { status: "SITE", url: channels.SITE };
  const social =
    channels.INSTAGRAM ||
    channels.FACEBOOK ||
    channels.TIKTOK ||
    channels.LINKEDIN ||
    channels.SOCIAL;
  if (social) return { status: "SOCIAL", url: social };
  if (channels.MAPS) return { status: "MAPS", url: channels.MAPS };
  return { status: "NOT_FOUND", url: null };
}

export function classifyPresence(
  company: Company,
  results: SearchResult[],
): Pick<Presence, "status" | "url"> {
  return primaryPresence(classifyChannels(company, results));
}

@Injectable()
export class DigitalPresenceService implements OnModuleInit {
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private workerRunning = false;
  private workerRequested = false;
  constructor(
    @Inject(DATABASE_ADAPTER) private readonly db: DatabaseAdapterPort,
    @Optional() private readonly cache?: QueryCacheService,
  ) {}

  private searchWeb(query: string): Promise<SearchResult[]> {
    return this._searchSearxng(query);
  }

  private firecrawlQueue: Promise<unknown> = Promise.resolve();
  private firecrawlNotBefore = 0;
  private firecrawlBalanceUntil = 0;
  private firecrawlRequests: number[] = [];
  private readonly pendingFallbacks = new Set<string>();

  private scheduleFallback(cnpj: string) {
    if (this.pendingFallbacks.has(cnpj)) return;
    this.pendingFallbacks.add(cnpj);
    setImmediate(() => {
      void this.verify([cnpj], "fallback").catch(() => undefined)
        .finally(() => this.pendingFallbacks.delete(cnpj));
    });
  }

  private searchFirecrawl(query: string): Promise<SearchResult[]> {
    const task = this.firecrawlQueue.then(async () => {
      const key = process.env.FIRECRAWL_API_KEY?.trim();
      if (!key || Date.now() < this.firecrawlNotBefore) throw new Error("Firecrawl indisponível.");
      if (Date.now() >= this.firecrawlBalanceUntil) {
        const usage = await fetch("https://api.firecrawl.dev/v2/team/credit-usage", {
          headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000),
        });
        if (!usage.ok) throw new Error("Saldo Firecrawl indisponível.");
        const balance = await usage.json() as { success?: boolean; data?: { remainingCredits?: number } };
        if (!balance.success || typeof balance.data?.remainingCredits !== "number" || balance.data.remainingCredits < 2) {
          this.firecrawlNotBefore = Date.now() + 60000;
          throw new Error("Saldo Firecrawl insuficiente.");
        }
        this.firecrawlBalanceUntil = Date.now() + 60000;
      }
      this.firecrawlRequests = this.firecrawlRequests.filter(time => time > Date.now() - 60000);
      if (this.firecrawlRequests.length >= 10) {
        await new Promise(resolve => setTimeout(resolve, this.firecrawlRequests[0] + 60100 - Date.now()));
        this.firecrawlRequests = this.firecrawlRequests.filter(time => time > Date.now() - 60000);
      }
      this.firecrawlRequests.push(Date.now());
      const response = await fetch("https://api.firecrawl.dev/v2/search", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ query, limit: 10, sources: ["web"], lane: "instant", country: "BR", timeout: 15000 }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) {
        if (response.status === 429 || response.status === 402) {
          const retry = Number(response.headers.get("Retry-After"));
          this.firecrawlNotBefore = Date.now() + (retry > 0 ? retry * 1000 : 60000);
        }
        throw new Error("Firecrawl indisponível.");
      }
      const data = await response.json() as { success?: boolean; data?: { web?: SearchResult[] } };
      if (!data.success || !Array.isArray(data.data?.web)) throw new Error("Resposta Firecrawl inválida.");
      return data.data.web;
    });
    this.firecrawlQueue = task.catch(() => undefined);
    return task;
  }

  private async _searchSearxng(query: string): Promise<SearchResult[]> {
    const searxUrl = process.env.SEARXNG_URL?.trim().replace(/\/+$/, "");
    if (!searxUrl) throw new Error("SearXNG não configurado.");
    const t0 = Date.now();
    try {
      const response = await fetch(`${searxUrl}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          q: query,
          format: "json",
          language: "pt-BR",
          categories: "general",
          engines: "bing",
        }),
        signal: AbortSignal.timeout(3500),
      });
      if (!response.ok) {
        console.log(
          `[SEARXNG] "${query.slice(0, 60)}" → HTTP ${response.status} (${Date.now() - t0}ms)`,
        );
        throw new Error("Busca local indisponível.");
      }
      const data = (await response.json()) as {
        results?: Array<{ title?: string; url?: string; content?: string }>;
        unresponsive_engines?: Array<unknown>;
      };
      const unresponsiveNames = (data.unresponsive_engines || []).map((e) =>
        typeof e === "string" ? e : ((e as any)?.[0] ?? String(e)),
      );
      const unresponsive = unresponsiveNames.length;
      console.log(
        `[SEARXNG] "${query.slice(0, 60)}" → ${data.results?.length ?? 0} results (${Date.now() - t0}ms)${unresponsive ? ` ⚠ unresponsive: [${unresponsiveNames.join(", ")}]` : ""}`,
      );
      if (!Array.isArray(data.results))
        throw new Error("Busca local indisponível.");
      if (!data.results.length && unresponsive)
        throw new Error("Busca local indisponível.");
      return data.results.map((result) => ({
        title: result.title,
        url: result.url,
        description: result.content,
      }));
    } catch (err) {
      const ms = Date.now() - t0;
      if (
        (err as Error)?.name === "TimeoutError" ||
        (err as Error)?.name === "AbortError"
      ) {
        console.log(`[SEARXNG] "${query.slice(0, 60)}" → TIMEOUT (${ms}ms)`);
          throw new Error("Busca local indisponível.");
      }
      if ((err as Error)?.message?.includes("indisponível")) throw err;
      console.log(
        `[SEARXNG] "${query.slice(0, 60)}" → ERROR ${(err as Error)?.message} (${ms}ms)`,
      );
        throw new Error("Busca local indisponível.");
    }
  }

  async onModuleInit() {
    await this.db.execute(
      "CREATE TABLE IF NOT EXISTS developer_presence (cnpj TEXT PRIMARY KEY, status TEXT NOT NULL, url TEXT, checked_at TEXT NOT NULL, source TEXT NOT NULL)",
    );
    await this.db.execute(
      "CREATE INDEX IF NOT EXISTS idx_developer_presence_status ON developer_presence(status)",
    );
    await this.db
      .execute(`CREATE TABLE IF NOT EXISTS developer_presence_channels (
      cnpj TEXT NOT NULL, channel TEXT NOT NULL, url TEXT NOT NULL, checked_at TEXT NOT NULL,
      source TEXT NOT NULL, PRIMARY KEY (cnpj, channel))`);
    this.cache?.invalidateAll();
    const automaticSites = await this.db.query<{
      cnpj: string;
      url: string | null;
      nome_fantasia: string | null;
      razao_social: string | null;
    }>(
      `SELECT p.cnpj, p.url, e.nome_fantasia, emp.razao_social FROM developer_presence p
       LEFT JOIN estabelecimentos e ON e.cnpj = p.cnpj
       LEFT JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
       WHERE p.source IN ('FIRECRAWL', 'FIRECRAWL_V2', 'FIRECRAWL_V3', 'FIRECRAWL_V4', 'SEARXNG', 'CADASTRAL_EMAIL') AND p.status = 'SITE'`,
    );
    for (const row of automaticSites) {
      if (
        !isDirectoryUrl(row.url) &&
        row.url &&
        matchesCompanyDomain(row.url, {
          ...row,
          razao_social: row.razao_social || "",
        })
      )
        continue;
      await this.db.execute(
        "DELETE FROM developer_presence WHERE cnpj = ? AND source IN ('FIRECRAWL', 'FIRECRAWL_V2', 'FIRECRAWL_V3', 'FIRECRAWL_V4', 'SEARXNG', 'CADASTRAL_EMAIL') AND status = 'SITE'",
        [row.cnpj],
      );
      await this.db.execute(
        "DELETE FROM developer_presence_channels WHERE cnpj = ? AND channel = 'SITE' AND source <> 'MANUAL'",
        [row.cnpj],
      );
      const remaining = await this.db.query<{ channel: Channel; url: string; source: string }>(
        "SELECT channel, url, source FROM developer_presence_channels WHERE cnpj = ?", [row.cnpj]);
      const channels: Channels = {};
      for (const entry of remaining) {
        if (presenceChannels.includes(entry.channel) && entry.url) channels[entry.channel] = entry.url;
      }
      const primary = primaryPresence(channels);
      if (primary.url) {
        const source = remaining.find(entry => entry.url === primary.url)?.source || "SEARXNG";
        await this.save({ cnpj: row.cnpj, ...primary, source, checkedAt: new Date().toISOString(), channels });
      }
      this.cache?.invalidateCnpj(row.cnpj);
    }
    const legacy = await this.db.query<{
      cnpj: string;
      status: PresenceStatus;
      url: string | null;
      checked_at: string;
      source: string;
    }>(
      "SELECT * FROM developer_presence WHERE url IS NOT NULL AND status IN ('SITE', 'SOCIAL', 'MAPS')",
    );
    for (const row of legacy) {
      const channel = channelFor(row.status, row.url);
      if (channel && row.url)
        await this.db.execute(
          `INSERT INTO developer_presence_channels (cnpj, channel, url, checked_at, source)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(cnpj, channel) DO NOTHING`,
          [row.cnpj, channel, row.url, row.checked_at, row.source],
        );
    }
    await this.db.execute(`CREATE TABLE IF NOT EXISTS developer_presence_jobs (
      id TEXT PRIMARY KEY, status TEXT NOT NULL, filters TEXT, next_page INTEGER NOT NULL,
      scan_done INTEGER NOT NULL, message TEXT, resume_at TEXT, created_at TEXT NOT NULL)`);
    await this.db
      .execute(`CREATE TABLE IF NOT EXISTS developer_presence_job_items (
      job_id TEXT NOT NULL, cnpj TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY (job_id, cnpj))`);
    await this.db.execute(
      "CREATE TABLE IF NOT EXISTS developer_presence_selection (cnpj TEXT PRIMARY KEY, selected_at TEXT NOT NULL)",
    );
    await this.db.execute(
      "CREATE INDEX IF NOT EXISTS idx_presence_job_items_order ON developer_presence_job_items(job_id, status, cnpj)",
    );
     
    await this.db.execute(
      `UPDATE developer_presence_jobs SET status = 'cancelled', resume_at = NULL,
      message = 'Lote antigo cancelado. Selecione as empresas desejadas.'
      WHERE status IN ('draft', 'queued', 'running', 'waiting', 'paused') AND (filters IS NULL OR filters <> ?)`,
      ['{"selected":true}'],
    );
    await this.db.execute(
      "UPDATE developer_presence_job_items SET status = 'pending' WHERE status = 'running'",
    );
    await this.db.execute(
      "UPDATE developer_presence_jobs SET status = 'queued' WHERE status = 'running'",
    );
    if (process.env.NODE_ENV !== "test") this.kickWorker();
  }

  async getSelection() {
    const rows = await this.db.query<{
      cnpj: string;
      name: string | null;
    }>(`SELECT s.cnpj,
      COALESCE(NULLIF(e.nome_fantasia, ''), emp.razao_social) AS name FROM developer_presence_selection s
      LEFT JOIN estabelecimentos e ON e.cnpj = s.cnpj
      LEFT JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico ORDER BY s.selected_at`);
    const pending = await this.db.queryOne<{
      total: number | string;
    }>(`SELECT COUNT(*) AS total FROM developer_presence_selection s
      LEFT JOIN developer_presence p ON p.cnpj = s.cnpj WHERE p.cnpj IS NULL`);
    return {
      cnpjs: rows.map((row) => row.cnpj),
      companies: rows,
      unverified: Number(pending?.total || 0),
    };
  }

  async selectForContact(cnpj: string, selected: unknown) {
    if (!/^\d{14}$/.test(cnpj) || typeof selected !== "boolean")
      throw new BadRequestException("Seleção inválida.");
    if (selected)
      await this.db.execute(
        `INSERT INTO developer_presence_selection (cnpj, selected_at) VALUES (?, ?)
      ON CONFLICT(cnpj) DO NOTHING`,
        [cnpj, new Date().toISOString()],
      );
    else
      await this.db.execute(
        "DELETE FROM developer_presence_selection WHERE cnpj = ?",
        [cnpj],
      );
    return this.getSelection();
  }

  async selectManyForContact(cnpjs: unknown, selected: unknown) {
    if (
      !Array.isArray(cnpjs) ||
      !cnpjs.length ||
      cnpjs.length > 100 ||
      typeof selected !== "boolean" ||
      cnpjs.some((cnpj) => typeof cnpj !== "string" || !/^\d{14}$/.test(cnpj))
    )
      throw new BadRequestException("Seleção inválida.");
    for (const cnpj of new Set(cnpjs as string[])) {
      if (selected)
        await this.db.execute(
          "INSERT INTO developer_presence_selection (cnpj, selected_at) VALUES (?, ?) ON CONFLICT(cnpj) DO NOTHING",
          [cnpj, new Date().toISOString()],
        );
      else
        await this.db.execute(
          "DELETE FROM developer_presence_selection WHERE cnpj = ?",
          [cnpj],
        );
    }
    return this.getSelection();
  }

  async createSelectedJob(recheck: boolean) {
    const id = randomUUID();
    await this.db.execute(
      `INSERT INTO developer_presence_jobs (id, status, filters, next_page, scan_done, created_at)
      VALUES (?, 'draft', ?, 1, 1, ?)`,
      [id, '{"selected":true}', new Date().toISOString()],
    );
    await this.db.execute(
      `INSERT INTO developer_presence_job_items (job_id, cnpj, status)
      SELECT ?, s.cnpj, 'pending' FROM developer_presence_selection s
      LEFT JOIN developer_presence p ON p.cnpj = s.cnpj ${recheck ? "WHERE p.cnpj IS NOT NULL" : "WHERE p.cnpj IS NULL"}`,
      [id],
    );
    return this.getJob(id);
  }

  async verifySelected(values: unknown) {
    if (
      !Array.isArray(values) ||
      !values.length ||
      values.length > 3 ||
      values.some(
        (value) => typeof value !== "string" || !/^\d{14}$/.test(value),
      )
    ) {
      throw new BadRequestException("CNPJs inválidos.");
    }
    const selected = await this.db.query<{ cnpj: string }>(
      `SELECT cnpj FROM developer_presence_selection WHERE cnpj IN (${values.map(() => "?").join(",")})`,
      values,
    );
    if (values.some((value) => !selected.some((row) => row.cnpj === value)))
      throw new BadRequestException(
        "Selecione a empresa para contato antes de verificar.",
      );
    return this.verify(values);
  }

  async getJob(id: string) {
    const job = await this.db.queryOne<{
      id: string;
      status: string;
      scan_done: number;
      message: string | null;
      filters: string | null;
    }>(
      "SELECT id, status, scan_done, message, filters FROM developer_presence_jobs WHERE id = ?",
      [id],
    );
    if (!job) throw new BadRequestException("Lote não encontrado.");
    const counts = await this.db.query<{
      status: string;
      total: number | string;
    }>(
      "SELECT status, COUNT(*) AS total FROM developer_presence_job_items WHERE job_id = ? GROUP BY status",
      [id],
    );
    const stats = Object.fromEntries(
      counts.map((row) => [row.status, Number(row.total)]),
    );
    return {
      id,
      status: job.status,
      scanning: !job.scan_done,
      selectionOnly: job.filters === '{"selected":true}',
      message: job.message,
      total: Object.values(stats).reduce(
        (sum: number, value) => sum + value,
        0,
      ),
      done: stats.done || 0,
      partial: stats.partial || 0,
      failed: stats.failed || 0,
      skipped: stats.skipped || 0,
    };
  }

  async startJob(id: string) {
    const job = await this.getJob(id);
    if (!job.selectionOnly)
      throw new BadRequestException(
        "Selecione empresas para criar um novo lote.",
      );
    if (!["draft", "paused", "cancelled", "completed"].includes(job.status))
      return job;
    await this.db.execute(
      "UPDATE developer_presence_job_items SET status = 'pending' WHERE job_id = ? AND status IN ('partial', 'failed', 'running')",
      [id],
    );
    await this.db.execute(
      "UPDATE developer_presence_jobs SET status = 'queued', message = NULL WHERE id = ?",
      [id],
    );
    if (process.env.NODE_ENV !== "test") this.kickWorker();
    return this.getJob(id);
  }

  async cancelJob(id: string) {
    await this.getJob(id);
    await this.db.execute(
      "UPDATE developer_presence_jobs SET status = 'cancelled', resume_at = NULL, message = 'Pausado pelo usuário.' WHERE id = ? AND status IN ('draft', 'queued', 'running', 'paused', 'waiting')",
      [id],
    );
    return this.getJob(id);
  }

  private kickWorker() {
    if (this.workerRunning) {
      this.workerRequested = true;
      return;
    }
    this.workerRunning = true;
    setImmediate(() => {
      void this.runJobs()
        .catch(() => undefined)
        .finally(() => {
          this.workerRunning = false;
          if (this.workerRequested) {
            this.workerRequested = false;
            this.kickWorker();
          }
        });
    });
  }

  async resumeAfterDatabaseUpdate() {
    await this.db.execute(
      "UPDATE developer_presence_job_items SET status = 'pending' WHERE status = 'running'",
    );
    await this.db.execute(
      "UPDATE developer_presence_jobs SET status = 'queued' WHERE status = 'running'",
    );
    if (process.env.NODE_ENV !== "test") this.kickWorker();
  }

  private async runJobs() {
     
    const concurrency = Math.max(
      1,
      Math.min(
        parseInt(process.env.PRESENCE_JOB_CONCURRENCY || "3", 10) || 3,
        20,
      ),
    );
    while (true) {
      await this.db.execute(
        `UPDATE developer_presence_job_items SET status = 'pending' WHERE status = 'partial' AND job_id IN
        (SELECT id FROM developer_presence_jobs WHERE status = 'waiting' AND resume_at <= ?)`,
        [new Date().toISOString()],
      );
      await this.db.execute(
        "UPDATE developer_presence_jobs SET status = 'queued', resume_at = NULL WHERE status = 'waiting' AND resume_at <= ?",
        [new Date().toISOString()],
      );
      const job = await this.db.queryOne<{
        id: string;
        filters: string | null;
        next_page: number;
        scan_done: number;
      }>(
        "SELECT id, filters, next_page, scan_done FROM developer_presence_jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1",
      );
      if (!job) {
        const waiting = await this.db.queryOne<{ resume_at: string }>(
          "SELECT resume_at FROM developer_presence_jobs WHERE status = 'waiting' ORDER BY resume_at LIMIT 1",
        );
        if (this.wakeTimer) clearTimeout(this.wakeTimer);
        if (waiting) {
          const delay = Math.min(
            2147483647,
            Math.max(0, Date.parse(waiting.resume_at) - Date.now()),
          );
          this.wakeTimer = setTimeout(() => this.kickWorker(), delay);
          this.wakeTimer.unref?.();
        }
        return;
      }
      await this.db.execute(
        "UPDATE developer_presence_jobs SET status = 'running' WHERE id = ? AND status = 'queued'",
        [job.id],
      );
      try {
         
         
         
        let done = false;
        while (!done) {
          const state = await this.db.queryOne<{ status: string }>(
            "SELECT status FROM developer_presence_jobs WHERE id = ?",
            [job.id],
          );
          if (state?.status !== "running") break;

           
          const items = await this.db.query<{ cnpj: string }>(
            `SELECT cnpj FROM developer_presence_job_items WHERE job_id = ? AND status = 'pending' ORDER BY cnpj LIMIT ?`,
            [job.id, concurrency],
          );

          if (!items.length) {
            const partial = await this.db.queryOne<{ cnpj: string }>(
              "SELECT cnpj FROM developer_presence_job_items WHERE job_id = ? AND status = 'partial' LIMIT 1",
              [job.id],
            );
            if (partial && this.firecrawlNotBefore > Date.now()) {
              await this.db.execute(
                "UPDATE developer_presence_jobs SET status = 'waiting', resume_at = ?, message = 'Aguardando a liberação da Firecrawl.' WHERE id = ? AND status = 'running'",
                [new Date(this.firecrawlNotBefore).toISOString(), job.id],
              );
              break;
            }
            if (partial && this.firecrawlNotBefore > 0) {
              this.firecrawlNotBefore = 0;
              await this.db.execute(
                "UPDATE developer_presence_job_items SET status = 'pending' WHERE job_id = ? AND status = 'partial'",
                [job.id],
              );
              continue;
            }
            await this.db.execute(
              "UPDATE developer_presence_jobs SET status = 'completed' WHERE id = ? AND status = 'running'",
              [job.id],
            );
            done = true;
            break;
          }

           
          for (const item of items) {
            await this.db.execute(
              "UPDATE developer_presence_job_items SET status = 'running' WHERE job_id = ? AND cnpj = ?",
              [job.id, item.cnpj],
            );
          }

          await Promise.all(
            items.map(async (item) => {
              const selected = await this.db.queryOne<{ cnpj: string }>(
                "SELECT cnpj FROM developer_presence_selection WHERE cnpj = ?",
                [item.cnpj],
              );
              if (!selected) {
                await this.db.execute(
                  "UPDATE developer_presence_job_items SET status = 'skipped' WHERE job_id = ? AND cnpj = ?",
                  [job.id, item.cnpj],
                );
                return;
              }
              const result = await this.verify([item.cnpj]);
              const status = result.errors.length
                ? result.results.length
                  ? "partial"
                  : "failed"
                : "done";
              await this.db.execute(
                "UPDATE developer_presence_job_items SET status = ? WHERE job_id = ? AND cnpj = ?",
                [status, job.id, item.cnpj],
              );
            }),
          );
        }
      } catch {
        await this.db.execute(
          "UPDATE developer_presence_jobs SET status = 'paused', message = 'Falha temporária. Retome o lote para continuar.' WHERE id = ? AND status = 'running'",
          [job.id],
        );
        await this.db.execute(
          "UPDATE developer_presence_job_items SET status = 'pending' WHERE job_id = ? AND status = 'running'",
          [job.id],
        );
      }
    }
  }

  configuration() {
    const local = Boolean(process.env.SEARXNG_URL?.trim());
    const hasKey = Boolean(process.env.FIRECRAWL_API_KEY?.trim());
    return {
      configured: local || hasKey,
      provider:
        local && hasKey ? "SEARXNG+FIRECRAWL" : local ? "SEARXNG" : "FIRECRAWL",
      hasKey,
      batchJobs: true,
    };
  }

  async get(cnpjs: string[]) {
    if (cnpjs.length > 100 || cnpjs.some((cnpj) => !/^\d{14}$/.test(cnpj)))
      throw new BadRequestException("CNPJs inválidos.");
    const records = cnpjs.length
      ? await this.db.query<{
          cnpj: string;
          status: PresenceStatus;
          url: string | null;
          checked_at: string;
          source: string;
        }>(
          `SELECT * FROM developer_presence WHERE cnpj IN (${cnpjs.map(() => "?").join(",")})`,
          cnpjs,
        )
      : [];
    const links = cnpjs.length
      ? await this.db.query<{ cnpj: string; channel: Channel; url: string }>(
          `SELECT cnpj, channel, url FROM developer_presence_channels WHERE cnpj IN (${cnpjs.map(() => "?").join(",")})`,
          cnpjs,
        )
      : [];
    const channelsByCnpj = new Map<string, Channels>();
    for (const link of links)
      channelsByCnpj.set(link.cnpj, {
        ...channelsByCnpj.get(link.cnpj),
        [link.channel]: link.url,
      });
     
    return {
      ...this.configuration(),
      pendingCnpjs: cnpjs.filter(cnpj => this.pendingFallbacks.has(cnpj)),
      records: Object.fromEntries(
        records
          .filter(
            (row) =>
              !(
                [
                  "FIRECRAWL",
                  "FIRECRAWL_V2",
                  "FIRECRAWL_V3",
                  "FIRECRAWL_V4",
                  "SEARXNG",
                ].includes(row.source) &&
                row.status === "SITE" &&
                isDirectoryUrl(row.url)
              ),
          )
          .map((row) => [
            row.cnpj,
            {
              cnpj: row.cnpj,
              status: row.status,
              url: row.url,
              checkedAt: row.checked_at,
              source: row.source,
              channels: channelsByCnpj.get(row.cnpj) || {},
            },
          ]),
      ),
    };
  }

  private async save(record: Presence) {
    await this.db.execute(
      `INSERT INTO developer_presence (cnpj, status, url, checked_at, source) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(cnpj) DO UPDATE SET status = excluded.status, url = excluded.url, checked_at = excluded.checked_at, source = excluded.source`,
      [record.cnpj, record.status, record.url, record.checkedAt, record.source],
    );
    this.cache?.invalidateCnpj(record.cnpj);
    return record;
  }

  private async saveChannel(
    cnpj: string,
    channel: Channel,
    url: string,
    checkedAt: string,
    source: string,
  ) {
    await this.db.execute(
      `INSERT INTO developer_presence_channels (cnpj, channel, url, checked_at, source)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(cnpj, channel) DO UPDATE SET
      url = excluded.url, checked_at = excluded.checked_at, source = excluded.source`,
      [cnpj, channel, url, checkedAt, source],
    );
  }

  async setManual(
    cnpj: string,
    input: { status?: unknown; url?: unknown; channels?: unknown },
  ) {
    if (
      input &&
      typeof input.channels === "object" &&
      input.channels !== null
    ) {
      if (!/^\d{14}$/.test(cnpj))
        throw new BadRequestException("CNPJ inválido.");
      const channels: Channels = {};
      for (const [key, value] of Object.entries(input.channels)) {
        if (
          !presenceChannels.includes(key as Channel) ||
          typeof value !== "string"
        )
          throw new BadRequestException("Canal inválido.");
        if (!value.trim()) continue;
        try {
          const url = new URL(value.trim());
          if (
            !["http:", "https:"].includes(url.protocol) ||
            url.username ||
            url.password
          )
            throw new Error();
          channels[key as Channel] = url.href;
        } catch {
          throw new BadRequestException("Informe URLs HTTP ou HTTPS válidas.");
        }
      }
      const primary = primaryPresence(channels);
      if (!Object.keys(channels).length) {
        await this.db.execute(
          "DELETE FROM developer_presence_channels WHERE cnpj = ?",
          [cnpj],
        );
        await this.db.execute("DELETE FROM developer_presence WHERE cnpj = ?", [
          cnpj,
        ]);
        this.cache?.invalidateCnpj(cnpj);
        return null;
      }
      const checkedAt = new Date().toISOString();
      await this.db.execute(
        "DELETE FROM developer_presence_channels WHERE cnpj = ?",
        [cnpj],
      );
      for (const channel of presenceChannels)
        if (channels[channel])
          await this.saveChannel(
            cnpj,
            channel,
            channels[channel]!,
            checkedAt,
            "MANUAL",
          );
      return this.save({
        cnpj,
        ...primary,
        channels,
        checkedAt,
        source: "MANUAL",
      });
    }
    if (
      !/^\d{14}$/.test(cnpj) ||
      !presenceStatuses.includes(input?.status as PresenceStatus)
    ) {
      throw new BadRequestException("CNPJ ou situação inválida.");
    }
    const status = input.status as PresenceStatus;
    if (status === "UNVERIFIED") {
      await this.db.execute("DELETE FROM developer_presence WHERE cnpj = ?", [
        cnpj,
      ]);
      await this.db.execute(
        "DELETE FROM developer_presence_channels WHERE cnpj = ?",
        [cnpj],
      );
      this.cache?.invalidateCnpj(cnpj);
      return null;
    }
    let url: string | null = null;
    if (typeof input.url === "string" && input.url.trim()) {
      try {
        const parsed = new URL(input.url.trim());
        if (
          !["http:", "https:"].includes(parsed.protocol) ||
          parsed.username ||
          parsed.password
        )
          throw new Error();
        url = parsed.href;
      } catch {
        throw new BadRequestException("Informe uma URL HTTP ou HTTPS válida.");
      }
    }
    const record = await this.save({
      cnpj,
      status,
      url,
      checkedAt: new Date().toISOString(),
      source: "MANUAL",
    });
    const channel = channelFor(status, url);
    if (channel && url)
      await this.saveChannel(cnpj, channel, url, record.checkedAt, "MANUAL");
    return record;
  }

  async verify(cnpjs: unknown, mode: "normal" | "fast" | "fallback" = "normal") {
    const maxBatchSize = 3;  
    if (
      !Array.isArray(cnpjs) ||
      !cnpjs.length ||
      cnpjs.length > maxBatchSize ||
      cnpjs.some((cnpj) => typeof cnpj !== "string" || !/^\d{14}$/.test(cnpj))
    ) {
      throw new BadRequestException(
        `Informe de 1 a ${maxBatchSize} CNPJs válidos.`,
      );
    }
    const results: Presence[] = [];
    const errors: Array<{ cnpj: string; message: string }> = [];
    for (const cnpj of [...new Set(cnpjs)] as string[]) {
      const tCnpj = Date.now();
      try {
        const company = await this.db.queryOne<Company>(
          `SELECT e.cnpj, emp.razao_social, e.nome_fantasia, e.uf, e.correio_eletronico, mun.descricao AS cidade
          FROM estabelecimentos e JOIN empresas emp ON emp.cnpj_basico = e.cnpj_basico
          LEFT JOIN rfb_municipios mun ON mun.codigo = e.municipio_codigo WHERE e.cnpj = ?`,
          [cnpj],
        );
        if (!company) {
          errors.push({ cnpj, message: "Empresa não encontrada." });
          continue;
        }
        const emailSite = siteFromCompanyEmail(company);
        const name = company.nome_fantasia || company.razao_social;
        const searchName = name.replace(/["“”]/g, "").replace(/\s+/g, " ")
          .replace(/\b(LTDA|EIRELI|EPP|S\.?\s*A\.?)\s*$/i, "").trim() || name.replace(/"/g, "");
        const query = `"${searchName}" ${company.cidade || ""} ${company.uf || ""}`;
        const found: Channels = {};
        let completed = 0;
        const existing = await this.db.query<{
          channel: Channel;
          url: string;
          source: string;
        }>(
          "SELECT channel, url, source FROM developer_presence_channels WHERE cnpj = ?",
          [cnpj],
        );
        const channels: Channels = {};
        const sources: Partial<Record<Channel, string>> = {};
        for (const row of existing) {
          channels[row.channel] = row.url;
          sources[row.channel] = row.source;
        }
        const local = Boolean(process.env.SEARXNG_URL?.trim());
        const foundSources: Partial<Record<Channel, string>> = {};
        let partial = false;
        if (local && mode !== "fallback") {
          const searches = [query, query + " site:instagram.com", query + " Google Maps",
            `${searchName} ${company.cidade || ""} site oficial`];
          const outcomes = await Promise.allSettled(searches.map(text => this.searchWeb(text)));
          for (const [index, outcome] of outcomes.entries()) {
            if (outcome.status !== "fulfilled") { partial = true; continue; }
            completed++;
            const matches = classifyChannels(company, outcome.value);
            if (index === 1 || index === 2) {
              const targeted = classifyChannelsRelaxed(company, outcome.value, index === 1 ? "INSTAGRAM" : "MAPS");
              for (const channel of presenceChannels) if (!matches[channel] && targeted[channel]) matches[channel] = targeted[channel];
            }
            for (const channel of presenceChannels) {
              if (matches[channel] && !found[channel]) {
                found[channel] = matches[channel];
                foundSources[channel] = "SEARXNG";
              }
            }
          }
        }
        const needsFallback = !found.SITE && !channels.SITE && !emailSite && Boolean(process.env.FIRECRAWL_API_KEY?.trim());
        const backgroundFallback = mode === "fast" && needsFallback;
         
        if (needsFallback && mode !== "fast") {
          try {
            const matches = classifyChannels(company, await this.searchFirecrawl(
              `${searchName} ${company.cidade || ""} ${company.uf || ""} site oficial`));
            for (const channel of presenceChannels) {
              if (matches[channel]) {
                found[channel] = matches[channel];
                foundSources[channel] = "FIRECRAWL_V4";
              }
            }
            completed++;
          } catch { partial = true; }
        }
        const checkedAt = new Date().toISOString();
        if (emailSite && !found.SITE) {
          found.SITE = emailSite;
          foundSources.SITE = "CADASTRAL_EMAIL";
        }
        for (const channel of presenceChannels) {
          if (!found[channel] || sources[channel] === "MANUAL") continue;
          const source = foundSources[channel] || "SEARXNG";
          await this.saveChannel(
            cnpj,
            channel,
            found[channel]!,
            checkedAt,
            source,
          );
          channels[channel] = found[channel];
          sources[channel] = source;
        }
        if (!completed && !emailSite && !Object.keys(channels).length) {
          errors.push({
            cnpj,
            message:
              "Busca indisponível. Os canais existentes foram preservados.",
          });
        } else if (partial) {
          errors.push({
            cnpj,
            message: "Busca parcial. Alguns canais podem estar pendentes.",
          });
        }
        if ((!completed || partial) && !Object.keys(channels).length && !Object.keys(found).length) {
          if (backgroundFallback) this.scheduleFallback(cnpj);
          continue;
        }
        const primary = primaryPresence(channels);
        const primaryChannel = presenceChannels.find(
          (channel) => channels[channel] && channels[channel] === primary.url,
        );
        const record = await this.save({
          cnpj,
          ...primary,
          channels,
          checkedAt,
          source: primaryChannel
            ? sources[primaryChannel] || "FIRECRAWL_V3"
            : process.env.SEARXNG_URL?.trim()
              ? "SEARXNG"
              : "FIRECRAWL_V3",
        });
        results.push(record);
        if (backgroundFallback) this.scheduleFallback(cnpj);
        console.log(
          `[VERIFY] ${cnpj} → ${primary.status} ${primary.url || ""} (${Date.now() - tCnpj}ms)`,
        );
      } catch (error) {
        errors.push({ cnpj, message: "Não foi possível concluir a consulta." });
        console.log(`[VERIFY] ${cnpj} → ERROR ${error instanceof Error ? error.message : ""} (${Date.now() - tCnpj}ms)`);
      }
    }
    return { results, errors };
  }
}
