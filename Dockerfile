FROM node:22-alpine
WORKDIR /app
COPY server/package*.json server/
RUN cd server && npm ci --omit=dev
COPY server server
COPY shared shared
COPY public public
ENV PORT=8787
EXPOSE 8787
CMD ["node", "server/server.js"]
