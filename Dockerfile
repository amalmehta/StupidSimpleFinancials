# A single-file image. No build step and no dependencies to install, so this
# is almost entirely "copy the source in".
FROM node:24-alpine

# Run as a non-root user: the container holds financial data.
RUN addgroup -S ssf && adduser -S ssf -G ssf
WORKDIR /app

COPY package.json package-lock.json ./
# There are no runtime dependencies; this keeps the image honest if that changes.
RUN npm ci --omit=dev || true

COPY server ./server
COPY public ./public

# The store lives on a volume so it survives the container.
RUN mkdir -p /data && chown -R ssf:ssf /app /data
USER ssf
VOLUME /data

ENV SSF_DATA_DIR=/data \
    SSF_HOST=0.0.0.0 \
    PORT=4173
EXPOSE 4173

# SSF_HOST is 0.0.0.0 because a container has its own network namespace —
# publish the port only to 127.0.0.1 on the host, and set a passphrase.
HEALTHCHECK --interval=30s --timeout=3s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4173)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
