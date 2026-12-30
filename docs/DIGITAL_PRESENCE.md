# Presença digital na prospecção

Use **Editar** no cartão para registrar ou corrigir a presença digital manualmente. Os filtros consideram todos os registros da base.

## Busca gratuita

O serviço usa a busca instantânea da Firecrawl, sem chave quando o IP permite. A Firecrawl limita o uso anônimo por IP e pode recusá-lo. Nesse caso, crie uma conta no [plano gratuito](https://www.firecrawl.dev/pricing) e configure no `.env` do serviço

```env
FIRECRAWL_API_KEY=sua_chave_do_plano_gratuito
```

Reinicie o backend após alterar o arquivo. O plano gratuito tem cota mensal. Mantenha o pagamento por uso desativado na conta se desejar evitar cobranças. Consulte os [limites atuais](https://docs.firecrawl.dev/rate-limits).

Use **Verificar** no cartão ou **Verificar lote** para consultar até três empresas por vez. A busca roda somente mediante ação do usuário. Ao atingir a cota ou ocorrer falha, o registro permanece sem alteração.

A classificação considera nome e localização ou CNPJ. Revise os links encontrados. **Site provável** pode ser um homônimo e **Sem site encontrado** indica ausência de correspondência na consulta.
