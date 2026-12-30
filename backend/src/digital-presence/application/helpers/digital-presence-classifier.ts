export const presenceStatuses = [
  "SITE",
  "SOCIAL",
  "MAPS",
  "NOT_FOUND",
  "UNVERIFIED",
] as const;
export type PresenceStatus = (typeof presenceStatuses)[number];
export type SearchResult = { title?: string; url?: string; description?: string };
export type Presence = {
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
export type Channel = (typeof presenceChannels)[number];
export type Channels = Partial<Record<Channel, string>>;

export function channelFor(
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
export type Company = {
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

export function isDirectoryUrl(value: string | null, title = "", description = "") {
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

export function matchesCompanyDomain(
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

export function primaryPresence(channels: Channels): Pick<Presence, "status" | "url"> {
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

