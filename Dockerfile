FROM oven/bun:1.4 AS base
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM base AS web-build
COPY astro.config.ts ./
COPY src/ src/
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
RUN bun x astro build

FROM base
# T14: production runtime by default (final stage only — the deps/web-build
# stages above stay unset so builds are unaffected). This activates the
# NODE_ENV=production guards (dev-admin bypass refusal in admin-auth.ts,
# run.sh and cron) instead of relying on the operator setting it manually.
# The Home Assistant add-on uses this same image, so it inherits this too
# (config.yaml has no environment-defaults mechanism; add-on options arrive
# via /data/options.json, not env vars).
ENV NODE_ENV=production
RUN apt-get update \
  && apt-get install -y --no-install-recommends gosu \
  && rm -rf /var/lib/apt/lists/* \
  && useradd -m -u 10001 app \
  && mkdir -p /app/data /data
COPY --from=deps /app/node_modules ./node_modules
COPY . .
COPY --from=web-build /app/dist ./dist
COPY config.yaml run.sh ./

# The image boots as root ONLY so the entrypoint can fix ownership of the
# mounted volumes (`/data` add-on bind, `/app/data` named volume) and then
# drops to the unprivileged `app` user for the actual server processes.
RUN chown -R app:app /app && chmod +x run.sh

# In add-on mode, SUPERVISOR_TOKEN replaces HA_TOKEN
# Use run.sh to start web + expiry cron
CMD ["bash", "run.sh"]
