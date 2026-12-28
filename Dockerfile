# wrangler runs the Worker without a Cloudflare account
FROM node:22-trixie-slim AS wrangler
RUN npm install --global --no-audit --no-fund wrangler@4.151.0

FROM node:22-trixie-slim
# workerd reads the system certificates, and nothing here runs npm
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* /opt/yarn-v* \
        /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
        /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && install -d -o node -g node /app /data

ENV NODE_ENV=production \
    PORT=8787 \
    WRANGLER_SEND_METRICS=false \
    X_LOCAL_EXPLORER=false \
    WRANGLER_CLI=/opt/wrangler/node_modules/wrangler/wrangler-dist/cli.js

COPY --from=wrangler /usr/local/lib/node_modules/wrangler /opt/wrangler/node_modules/wrangler
RUN test -f "$WRANGLER_CLI"

WORKDIR /app
COPY --chmod=755 docker/entrypoint.sh /entrypoint.sh
COPY docker/*.mjs docker/wrangler.docker.toml ./
COPY worker.js ./worker.mjs
# the entrypoint rewrites public/config.js
COPY --chown=node:node public ./public

USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=10s --start-period=90s --retries=3 CMD ["node", "/app/healthcheck.mjs"]

ARG GIT_SHA=""
ARG GIT_BRANCH=""
ENV GIT_SHA=$GIT_SHA \
    GIT_BRANCH=$GIT_BRANCH

ENTRYPOINT ["/entrypoint.sh"]
