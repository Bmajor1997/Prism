FROM node:24-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=build-ca \
    if [ -f /run/secrets/build-ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build-ca; fi && \
    npm ci --omit=dev --ignore-scripts --no-audit
COPY money.js profit.js planning.js records.js bank.js imports.js report-status.js behavior-blocks.js views.js view-kit.js product-views.js metrics.js attribution.js social-oauth.js publishing.js publishing-views.js goals.js goal-views.js briefings.js briefing-views.js email.js email-views.js contact-views.js marketing-views.js detail-sections.js provider-details.js subscription-metrics.js google-reports.js google.js provider-response.js provider-activity.js server.js repository.js timeline.js directory.js database.js domain.js identity.js auth-limits.js security.js revenuecat.js github.js finance.js firebase.js notifications.js marketing.js studio.js feedback.js intelligence.js costs.js ai.js assets.js settings.js allocations.js subscriptions.js audience.js creative-workflow.js ./
COPY public ./public
ENV PRISM_DATA_DIR=/data
RUN chmod a+r *.js package*.json && chmod -R a+rX public && mkdir -p /data && chown node:node /data
ENV PRISM_MODE=hosted NODE_ENV=production
USER node
EXPOSE 4310
CMD ["node","server.js"]
