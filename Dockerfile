FROM node:24-slim
WORKDIR /app
COPY package.json server.js database.js domain.js identity.js security.js revenuecat.js github.js finance.js firebase.js notifications.js marketing.js studio.js feedback.js intelligence.js costs.js ai.js ./
COPY public ./public
ENV PRISM_DATA_DIR=/data
USER node
EXPOSE 4310
CMD ["node","server.js"]
