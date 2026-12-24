FROM python:3.12-slim
RUN pip install --no-cache-dir cisco-ai-skill-scanner==2.3.4
RUN mkdir /run/nimbase && chown 1000:1000 /run/nimbase
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
COPY worker.py /worker.py
CMD ["python", "-I", "/worker.py"]
