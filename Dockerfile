FROM node:22-slim
ENV NODE_ENV=production PORT=8090 DATA_DIR=/data
# Fonts for the PDF report, for the characters Geist lacks: DejaVu Sans (Greek, arrows, mathematical signs)
# and WenQuanYi Zen Hei (Chinese, Japanese, Korean). src/pdf.js finds them under /usr/share/fonts.
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-wqy-zenhei && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
