FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-calc python3-uno fonts-dejavu-core fonts-liberation && rm -rf /var/lib/apt/lists/* && useradd --uid 1000 --create-home --shell /usr/sbin/nologin workbook && install -d -m 0700 -o workbook -g workbook /run/bechat-workbook
COPY --chown=workbook:workbook personal/workbook_preview.py /opt/bechat/workbook_preview.py
USER workbook
CMD ["/usr/bin/python3","-I","/opt/bechat/workbook_preview.py"]
