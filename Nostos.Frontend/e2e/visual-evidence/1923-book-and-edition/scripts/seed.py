import json, urllib.request, sys, uuid
B=sys.argv[1]; D=sys.argv[2]; A=sys.argv[3]
def req(m,p,body=None,ct="application/json",raw=None):
    data=raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r=urllib.request.Request(B+p,data=data,method=m,headers={"Content-Type":ct} if data else {})
    with urllib.request.urlopen(r) as resp:
        t=resp.read(); return json.loads(t) if t else None
def upload(p,path,mime,field="file"):
    bd="----x"+uuid.uuid4().hex; fn=path.split("/")[-1]
    body=(f"--{bd}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{fn}\"\r\nContent-Type: {mime}\r\n\r\n").encode()+open(path,"rb").read()+f"\r\n--{bd}--\r\n".encode()
    return req("POST",p,raw=body,ct="multipart/form-data; boundary="+bd)
def patch(id,fields):
    b=req("GET",f"/api/books/{id}"); b.update(fields); return req("PUT",f"/api/books/{id}",b)
e=req("POST","/api/books",{"type":"ebook","title":"The Republic","author":"Plato"})
a=req("POST","/api/books",{"type":"audiobook","title":"The Republic","author":"Plato"})
p=req("POST","/api/books",{"type":"physical","title":"The Republic","author":"Plato"})
upload(f"/api/books/{e['id']}/file",f"{A}/tiny.epub","application/epub+zip")
upload(f"/api/books/{a['id']}/file",f"{D}/tone.mp3","audio/mpeg")
for b,c in ((e,"epub"),(a,"audio"),(p,"paper")): upload(f"/api/books/{b['id']}/cover",f"{D}/{c}.jpg","image/jpeg")
# #1922: description, subtitle, categories, series and firstPublished are the BOOK's
# (work's) values; editionDescription / editionSubtitle are this edition's own.
patch(e["id"],{"title":"The Republic","description":"Plato's Socratic dialogue on justice, the just city and the just person, written around 375 BCE. Socrates and his companions build an ideal city, Kallipolis, ruled by philosopher-kings, and discuss education, the theory of forms, the immortality of the soul and the place of poetry in society. This is the Benjamin Jowett translation.",
 "publisher":"Project Gutenberg","publishedDate":"1998","translator":"Benjamin Jowett","language":"en","categories":"Philosophy, Classics","pageCount":512})
patch(a["id"],{"editionDescription":"The Republic is a Socratic dialogue, authored by Plato around 375 BCE, concerning justice, the order and character of the just city-state, and the just man. It is Plato's best-known work, and one of the world's most influential works of philosophy and political theory, both intellectually and historically. In the dialogue, Socrates discusses the meaning of justice and whether the just man is happier than the unjust man with various Athenians and foreigners.",
 "publisher":"Strelbytskyy Multimedia Publishing","publishedDate":"2024","narrator":"Michael Scott","duration":"11h 2m","language":"en","categories":"Political Philosophy"})
patch(p["id"],{"editionSubtitle":"Second edition, revised","publisher":"Penguin Classics","publishedDate":"2003","translator":"Desmond Lee","isbn":"9780140455113","pageCount":416,"edition":"2nd edition","language":"en"})
for b in (a,p): req("POST",f"/api/books/{b['id']}/work/link",{"targetBookId":e["id"]})
patch(e["id"],{"rating":5,"firstPublished":"c. 375 BCE","categories":"Philosophy, Classics, Political Philosophy"})
for txt,b in (("Justice is doing one's own work and not meddling.",e),("The cave: the prisoners take shadows for the real.",a),("Philosopher-kings, or no end to the troubles of cities.",p)):
    try: req("POST",f"/api/books/{b['id']}/notes",{"content":txt,"selectedText":txt})
    except Exception as ex: print("note",ex)
print(json.dumps({"epub":e["id"],"audio":a["id"],"paper":p["id"]}))
