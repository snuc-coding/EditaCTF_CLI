FROM docker.io/library/python:3.13-alpine
COPY relay.py /app/relay.py
RUN adduser -D -u 10001 relay && mkdir -p /var/lib/smtp-relay && chown relay /var/lib/smtp-relay
USER relay
VOLUME /var/lib/smtp-relay
EXPOSE 2525
ENTRYPOINT ["python3", "-u", "/app/relay.py"]
CMD ["serve"]
