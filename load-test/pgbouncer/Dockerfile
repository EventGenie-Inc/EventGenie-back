FROM alpine:3.22
RUN apk add --no-cache pgbouncer && adduser -S -H pooler
COPY pgbouncer.ini userlist.txt /etc/pgbouncer/
USER pooler
CMD ["pgbouncer", "/etc/pgbouncer/pgbouncer.ini"]
