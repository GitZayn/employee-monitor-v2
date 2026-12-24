# Employee Monitor server — Node route. Open source, MIT License.
FROM node:22-alpine
WORKDIR /app
COPY index.js package.json ./
ENV PORT=3000 DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "index.js"]
