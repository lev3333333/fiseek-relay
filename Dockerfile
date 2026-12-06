FROM node:22-alpine
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY relay.mjs ./
ENV PORT=8080
CMD ["node", "relay.mjs"]
