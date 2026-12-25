FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TWIGGY_DB=/state/twiggy.sqlite
WORKDIR /app
COPY requirements.txt seed.py ./
RUN pip install --no-cache-dir -r requirements.txt && python seed.py \
    && useradd --uid 1000 --create-home twiggy && mkdir /state && chown twiggy /state
COPY app.py commerce.py gateway.py genie.py ./
COPY static ./static
USER twiggy
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD python -c "import urllib.request,os;urllib.request.urlopen('http://127.0.0.1:'+os.getenv('PORT','8000')+'/health',timeout=4)"
CMD ["sh","-c","exec uvicorn app:app --host 0.0.0.0 --port ${PORT:-8000} --lifespan on"]
