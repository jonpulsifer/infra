FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS build
WORKDIR /repo
# The renderer also checks links to files outside docs/.
COPY . .
RUN bun install --frozen-lockfile --filter wiki
WORKDIR /repo/apps/wiki
RUN bun run build && test -s dist/index.html && test -s dist/search.json

FROM scratch
COPY --from=build /repo/apps/wiki/dist /dist
# The lift step calls docker create (not run), which requires a command.
CMD ["/bin/false"]
