FROM node:20-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
# The Angular build configuration: staging unless the deploy sets another, e.g. BUILD_CONFIGURATION=production.
# Railway passes a service variable of the same name in as this build argument.
ARG BUILD_CONFIGURATION=staging
RUN npm run build -- --configuration=$BUILD_CONFIGURATION --base-href=/

FROM caddy:2-alpine
COPY --from=build /app/dist/linkClientNext/browser /srv
# Railway provides the port in $PORT
CMD caddy file-server --root /srv --listen :$PORT
