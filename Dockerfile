FROM python:3.12-slim
WORKDIR /app
RUN mkdir /data && chown 65532:65532 /data
COPY app.py engine.py ./
COPY public ./public
USER 65532:65532
ENV HOST=0.0.0.0 APP_DB=/data/runs.sqlite3 PORT=8000 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8000
CMD ["python", "app.py"]
