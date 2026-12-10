FROM node:20-slim

WORKDIR /app

COPY package.json .
RUN npm install

COPY server.js mud-responses.js ./

EXPOSE 1234

CMD ["node", "server.js"]
