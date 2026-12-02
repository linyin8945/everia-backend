FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends util-linux ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY docker/package.json ./package.json
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node src/ ./src/
COPY --chown=node:node docker/register.mjs docker/runtime.mjs docker/public-fetch.mjs docker/server.mjs ./docker/
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
ENV PORT=8787 EVERIA_DB=/data/everia.sqlite NODE_ENV=production
EXPOSE 8787
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8787/readyz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["flock","--nonblock","--no-fork","/data/.everia.lock"]
CMD ["node","docker/server.mjs"]
