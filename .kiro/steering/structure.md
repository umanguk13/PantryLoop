# Repository Structure

```
pantryloop/
  apps/
    frontend/{web,mobile,desktop}      # PL-000: placeholder Nx projects. PL-001: real Angular, Capacitor, Electron
    api-gateway/
    services/{organization,donation,matching,reservation,fulfillment,notification,impact}-service/
  services/ai-intelligence-service/    # Python FastAPI, registered in Nx through project.json
  libs/
    frontend/core/{auth,api,permissions,layout,platform}      # PL-001
    frontend/shared/{ui,forms,models,utilities,validation}    # PL-001
    frontend/features/{donor,ngo,delivery,admin,donations,marketplace,reservations,fulfillment,impact}  # PL-001 onward
    contracts/{api,events,schemas}
    backend/{common,testing}
  infrastructure/{docker,compose,rabbitmq,redis,postgres,monitoring,deployment}
  database/<service>/                  # bootstrap SQL: schema, roles, grants, extensions, seed. No Prisma migrations here.
  docs/{product,architecture,api,workflows,database,security,deployment}
  docs/architecture/adr/               # architecture decision records
  .kiro/{steering,specs,hooks,agents}  # committed, never git-ignored
  tools/{generators,scripts}
  nx.json  package.json  tsconfig.base.json  docker-compose.yml  .env.example  .gitignore  LICENSE  README.md
```

## Node service layout
`src/config`, `src/modules/<domain>/{domain,application,infrastructure,presentation}`, `src/middleware`, `src/messaging`, `src/observability`, `src/app.ts`, `src/server.ts`, `openapi.yaml`, `prisma/` (schema and migrations), tests, Dockerfile.

## AI service layout
`app/{api,schemas,services,providers,core,observability}`, `tests`, `project.json` (Nx run-commands targets for lint, test, build).

## Rules
- One frontend codebase. No separate business implementations per platform.
- Platform differences live in adapters under `libs/frontend/core/platform` (PL-001).
- Services never import another service's code or ORM models. Share only `libs/contracts` and `libs/backend/common`.
- Domain rules stay out of controllers.
- Migrations: Prisma schema and migrations live in each service's `prisma/` folder. `database/<service>/` holds only environment bootstrap SQL.
- Naming: use `fulfillment` in code, paths, schema names, event names and internal identifiers.
