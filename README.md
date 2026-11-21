# NexScope — AI-Powered YouTube Niche Finder

Plataforma SaaS para encontrar nichos rentables en YouTube con análisis impulsado por IA (Z.ai), datos de tendencia, explorador de keywords, análisis de canales, brechas de contenido, planes de contenido, monetización y matriz de competidores.

## Stack

- **Next.js 16** (App Router) + React 19 + TypeScript
- **Tailwind CSS 4** + shadcn/ui + recharts + framer-motion
- **Prisma ORM** + SQLite
- **Autenticación JWT** (cookies httpOnly)
- **Z.ai Web Dev SDK** para generación de datos con IA en tiempo real
- **Zustand** para estado global

## Requisitos

- Node.js 20+
- npm (o bun/pnpm)

## Puesta en marcha

```bash
# 1. Instalar dependencias
npm install

# 2. Crear la base de datos SQLite a partir del schema de Prisma
npx prisma db push

# 3. Generar el cliente de Prisma (se ejecuta solo con db push, si no:)
npx prisma generate

# 4. Arrancar en modo desarrollo
npm run dev
```

Abre http://localhost:3000, regístrate y empieza a usar la plataforma.

## Variables de entorno (.env)

```
DATABASE_URL=file:../db/custom.db
JWT_SECRET=<openssl rand -hex 32>
JWT_EXPIRES_IN=24h
YOUTUBE_API_KEY=<opcional, también configurable desde la UI>
NODE_ENV=production|development  # fijada automáticamente por Next.js
```

> La ruta de `DATABASE_URL` es relativa a la carpeta `prisma/` (donde vive `schema.prisma`) y apunta a `db/custom.db` en la raíz del proyecto. La YouTube Data API key se configura desde la UI (vista Ajustes) y se persiste en la base de datos, no en archivos. `NODE_ENV` la establece Next.js automáticamente; no la declares manualmente en `.env`. El template `.env.example` documenta todas las variables usadas en `src/`.

## Características

- **Sin datos falsos**: si la IA no está disponible, los endpoints devuelven `503 { ok:false, source:'unavailable' }` y la UI muestra estado vacío con botón "Reintentar". Ninguna vista inventa URLs, ASINs ni métricas. Las salidas de IA se etiquetan explícitamente como estimaciones (badge "Estimación IA — no es dato medido" + `source: 'ai_estimate'`).
- **Banner de estado de IA**: cada vista informa si la IA está en vivo, no disponible o verificando.
- **Autenticación JWT** con cookies httpOnly y contraseñas hasheadas.
- **Persistencia multiusuario**: nichos, canales, historial de chat y planes guardados por usuario (optimistic UI).
- **Exportar a CSV** los planes de contenido.
- **Parser robusto de respuestas IA** (`extract-json.ts`): tolera fences markdown, texto extra y JSON con errores comunes.
- **Cache de IA en memoria** (`src/lib/cache.ts`): `/api/trends` (90 s) y `/api/keywords` (30 s) cachean por nicho para que múltiples usuarios compartiendo la misma consulta no paguen latencia ni quota por duplicado.

## Fuentes de datos: qué es real y qué es estimación

**Datos reales (YouTube Data API v3):**
- Búsqueda de canales por nicho (`/api/youtube` action `niche-search`)
- Estadísticas de canal por ID/handle (suscriptores, vistas totales, videos, fecha de creación)
- Videos de un canal (uploads + estadísticas por video)

**Estimaciones de IA (`source: 'ai_estimate'`, badge visible en la UI):**
- Tendencias por categoría (`/api/trends`) — growthRate, velocity, RPM, volumen de búsqueda
- Keywords con volumen/CPC/competencia (`/api/keywords`)
- Brechas de contenido y opportunity score (`/api/content-gaps`)
- Plan de contenido de 30 videos (`/api/content-plan`)
- Monetización estimada (`/api/monetization`)
- Análisis de competencia (`/api/competitor-analysis`)
- Productos ganadores / audios virales (`/api/winning-products`, `/api/viral-sounds`)
- Canales breakout (`/api/breakout-channels`)
- Espía de anuncios (`/api/ad-spy`)
- Heatmap de miniaturas y CTR (`/api/thumbnail-analyzer`)
- Respuestas del Agente IA (`/api/agent`, `/api/chat`)
- Respuestas de CAZADOR vía mesh (`/api/mesh/external-signals`) — datos capturados por el usuario en marketplaces reales, pero no verificados por NEX-SCOPE

**Catálogo plantilla (editable por el usuario):**
- Ofertas de afiliados (`/api/affiliate-offers`) — campos gravity/EPC/ventas de la plantilla inicial son ilustrativos, no medidos. El usuario puede editar/agregar/borrar sus propias ofertas.

## Vistas (21)

| # | Vista | Endpoint(s) | Fuente |
|---|---|---|---|
| 1 | Dashboard | `/api/dashboard` | datos del usuario (DB) |
| 2 | Buscador de Nichos | `/api/youtube` (niche-search) | YouTube Data API + scores calculados |
| 3 | Tendencias | `/api/trends` | IA estimación |
| 4 | Análisis de Canal | `/api/youtube` (channel-stats, channel-videos) | YouTube Data API |
| 5 | Brechas de Contenido | `/api/content-gaps` | IA estimación |
| 6 | Estimador Monetización | `/api/monetization` | IA estimación |
| 7 | Matriz de Competencia | `/api/youtube` + `/api/competitor-analysis` | YouTube API + IA estimación |
| 8 | Plan de Contenido | `/api/content-plan`, `/api/content-plans` | IA estimación + DB |
| 9 | Explorador Keywords | `/api/keywords` | IA estimación |
| 10 | Estudio de Video & CTR | `/api/agent` (tools) | IA estimación |
| 11 | Simulador de Feed | local + `/api/agent` | simulación + IA |
| 12 | Auditoría SEO | `/api/agent` (seo-audit tool) | IA estimación |
| 13 | Ad Spy | `/api/ad-spy` | IA estimación |
| 14 | Productos & Audios | `/api/winning-products`, `/api/viral-sounds` | IA estimación |
| 15 | Ofertas de Afiliados | `/api/affiliate-offers` | catálogo plantilla editable |
| 16 | Canales Ocultos (Vanta) | `/api/breakout-channels` | IA estimación |
| 17 | Heatmap Miniaturas | `/api/thumbnail-analyzer` | IA estimación |
| 18 | Automatizaciones | `/api/automations`, `/api/automations/dispatch` | reglas del usuario (DB) |
| 19 | Piloto Automático | `/api/scheduler`, `/api/scheduler/run-cycle` | config del usuario (DB) + fábrica |
| 20 | Agente IA | `/api/agent`, `/api/chat-messages` | IA + memoria |
| 21 | Extensión CAZADOR | `/api/cazador-download`, `/api/mesh/*` | señales del usuario |

## Endpoints

**Públicos (sin auth):** `GET /api` · `GET /api/health` · `GET /api/version` · `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/cazador-download`

**Autenticados (401 sin sesión):** `/api/auth/me`, `/api/auth/logout`, `/api/youtube`, `/api/trends`, `/api/keywords`, `/api/content-gaps`, `/api/content-plan`, `/api/content-plans`, `/api/monetization`, `/api/competitor-analysis`, `/api/dashboard`, `/api/chat`, `/api/chat-messages`, `/api/agent`, `/api/saved-niches`, `/api/saved-channels`, `/api/settings`, `/api/memory`, `/api/doctor`, `/api/mcp`, `/api/provider-settings`, `/api/agent-identity`, `/api/scheduler`, `/api/scheduler/run-cycle`, `/api/automations`, `/api/automations/dispatch`, `/api/affiliate-offers`, `/api/mesh/external-signals`, `/api/mesh/signals`, `/api/mesh/affiliate-offers`

**Rate limited:** login y registro (5 intentos / 15 min por IP+email), rutas mesh (5/min por IP vía Caddy).

## Estructura del proyecto

```
src/
  app/
    api/              # Endpoints REST (auth, keywords, trends, chat, etc.)
    layout.tsx        # Layout raíz
    page.tsx          # Página principal
    globals.css
  components/
    views/            # 21 vistas de la aplicación
    ui/               # Componentes shadcn/ui
    shared/           # Cards, banners, indicadores reutilizables
    auth/             # Modales de login/registro
  hooks/              # use-ai-status, use-youtube-api, use-toast, use-mobile
  lib/
    auth.ts           # JWT + hashing de contraseñas
    db.ts             # Cliente Prisma
    store.ts          # Estado global Zustand
    extract-json.ts   # Parser robusto de respuestas IA
    types.ts
prisma/
  schema.prisma       # Modelos: User, SavedNiche, SavedChannel, ChatMessage, ContentPlan, Setting
db/                   # Base de datos SQLite (se crea con prisma db push)
public/
scripts/              # Utilidades de desarrollo (inspección de DB, tests E2E)
```

## Endpoints principales

| Endpoint                | Descripción                                    |
|-------------------------|------------------------------------------------|
| `POST /api/auth/register` | Registro de usuario (JWT en cookie httpOnly) |
| `POST /api/auth/login`    | Login                                        |
| `GET  /api/health`        | Estado de disponibilidad de la IA            |
| `POST /api/keywords`      | Keywords de un nicho (IA)                    |
| `POST /api/trends`        | Tendencias de YouTube (IA)                   |
| `POST /api/content-gaps`  | Brechas de contenido (IA)                    |
| `POST /api/content-plan`  | Plan de contenido de 30 videos (IA)          |
| `POST /api/monetization`  | Estimación de ingresos RPM/CPM (IA)          |
| `POST /api/competitor-analysis` | Comparación de canales (IA)            |
| `POST /api/chat`          | Asistente conversacional (IA)                |
| `GET/POST/DELETE /api/saved-niches` | Nichos guardados por usuario       |
| `GET/POST/DELETE /api/saved-channels` | Canales guardados               |
| `GET/POST/DELETE /api/chat-messages` | Historial del chat               |
| `GET/POST/DELETE /api/content-plans` | Planes guardados                 |
| `GET  /api/dashboard`     | Métricas agregadas del usuario               |
| `GET/POST /api/youtube`   | Proxy a YouTube Data API v3                  |

## Scripts de producción

```bash
# 1. Compilar (output standalone + copia static/public al bundle)
npm run build

# 2. Arrancar en producción (puerto configurable con PORT, por defecto 3000)
npm start
```

> Nota: el script `start` inyecta automáticamente `DATABASE_URL=file:$(pwd)/db/custom.db` y arranca con `node` (no `bun`), porque el servidor standalone de Next.js NO carga el archivo `.env` automáticamente. En Windows usar `npm run start:win` (usa `cross-env` y ruta relativa). La base de datos debe existir previamente (`npx prisma db push`).

### Producción: Vercel vs self-hosting

| Aspecto | Self-hosting (PM2, Docker, `npm start`) | Vercel |
|---|---|---|
| `output: 'standalone'` | Necesario para servir `.next/standalone/server.js` sin `node_modules` | Ignorado — Vercel usa su propio pipeline |
| SQLite | Funciona (filesystem persistente) | **NO funciona** — el filesystem serverless es efímero y de solo lectura en runtime |
| Cache en memoria (`src/lib/cache.ts`) | Funciona (proceso único) | No efectivo (cada invocation serverless puede arrancar desde cero); usar Upstash Redis |
| `postinstall: prisma generate` | Innecesario pero inofensivo | Necesario — Vercel instala deps en build, no en runtime |
| `JWT_SECRET` | Seteado en entorno del proceso | Configurado en el panel de Vercel → Settings → Environment Variables |

**Migración a Postgres para Vercel**: la forma más económica y simple es **Turso** (libSQL hosted, compatible con Prisma) o **Neon** (Postgres serverless). El cambio en código es únicamente el bloque `datasource` de `schema.prisma` + la variable `DATABASE_URL`. No hay queries SQL crudas en el proyecto, así que toda la lógica multi-tenant (incluyendo los índices `@@index([userId])` añadidos en audit-3) funciona sin cambios.

### Migraciones Prisma

El proyecto usa `prisma db push` para sincronizar el schema con la DB (workflow de prototipo). Para producción se recomienda migraciones formales:

```bash
# Solo primera vez — genera el baseline `prisma/migrations/` a partir del estado actual
npx prisma migrate dev --name init

# Aplica migraciones pendientes en deploy (CI/CD, Vercel build, servidor)
npm run db:migrate:deploy
```

No se generaron migrations automáticas en audit-3 porque el proyecto se ha iterado con `db push` y un `migrate dev` requiere una DB limpia o un baseline explícito (`prisma migrate diff`). Documentar la transición cuando se decida promocionar el schema a "estable".

### Observabilidad

- `/api/health` → estado de disponibilidad de la IA + latencia (cache 60 s).
- Logs: en dev, Prisma loguea queries (`log: ['query', 'error', 'warn']`); en producción solo `['error', 'warn']` para evitar fugas de datos sensibles en logs.
- `safeErrorMessage` (audit-1) y `logError` (`src/lib/errors.ts`) centralizan el manejo de errores server-side.
- Brecha documentada: no hay `/api/version` con hash de commit ni Sentry/Datadog; pendiente de infra externa.
