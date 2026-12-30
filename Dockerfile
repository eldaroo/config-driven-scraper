FROM mcr.microsoft.com/playwright:v1.66.1-noble

ENV NODE_ENV=production HOST=0.0.0.0
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY configs ./configs

USER pwuser
EXPOSE 3000
CMD ["node", "src/server.js"]
