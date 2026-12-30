# Busca local

O backend usa SearXNG quando `SEARXNG_URL` está definido no ambiente. Nesta instalação, a instância fica em `http://127.0.0.1:8888`.

Para iniciar após instalar o Docker Desktop, execute nesta pasta:

```powershell
node setup.cjs
docker compose -f compose.yml up -d
```

Para parar, use `docker compose -f compose.yml down`. O arquivo `config/settings.yml` é gerado pelo script e preservado entre reinícios. No backend, configure `SEARXNG_URL=http://127.0.0.1:8888` e reinicie a API.

O SearXNG não cobra créditos por consulta. Os buscadores externos podem limitar ou recusar consultas, e os resultados de redes sociais e Maps dependem da indexação. Não há garantia de volume ilimitado ou cobertura completa. A aplicação preserva os canais já registrados quando a busca falha.

Para voltar à Firecrawl, remova `SEARXNG_URL` do ambiente do backend e reinicie a API. Nesse modo, a Firecrawl pode consumir créditos.
