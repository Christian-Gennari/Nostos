import json, sys, urllib.request, uuid
B, D = sys.argv[1], sys.argv[2]
def req(m,p,body=None,raw=None,ct="application/json"):
    data=raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r=urllib.request.Request(B+p,data=data,method=m,headers={"Content-Type":ct} if data else {})
    with urllib.request.urlopen(r) as x: t=x.read(); return json.loads(t) if t else None
def cover(id,c):
    bd="----x"+uuid.uuid4().hex
    body=(f"--{bd}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{c}.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n").encode()+open(f"{D}/{c}.jpg","rb").read()+f"\r\n--{bd}--\r\n".encode()
    req("POST",f"/api/books/{id}/cover",raw=body,ct="multipart/form-data; boundary="+bd)
def patch(id,fields):
    b=req("GET",f"/api/books/{id}"); b.update(fields); return req("PUT",f"/api/books/{id}",b)
out={}
for typ,t,a,c in [("ebook","War and Peace","Leo Tolstoy","c1"),("audiobook","War and Peace","Leo Tolstoy","c1a"),("physical","Meditations","Marcus Aurelius","c2"),
  ("physical","Ethics","Baruch Spinoza","c3"),("physical","The Magic Mountain","Thomas Mann","c4"),("physical","Candide","Voltaire","c5"),("audiobook","Nausea","Jean-Paul Sartre","c6")]:
    b=req("POST","/api/books",{"type":typ,"title":t,"author":a}); cover(b["id"],c); out[c]=b["id"]
req("POST",f"/api/books/{out['c1a']}/work/link",{"targetBookId":out["c1"]})
# A single-edition book with filled book and edition fields, for the one-list
# Edit book dialog shot (#1924).
patch(out["c2"],{"description":"The private reflections of the Roman emperor Marcus Aurelius, written as reminders to himself while on campaign.","categories":"Philosophy, Stoicism","firstPublished":"180","publisher":"Modern Library","translator":"Gregory Hays","placeOfPublication":"New York","publishedDate":"2002","edition":"Modern Library paperback","isbn":"9780812968255","pageCount":256,"language":"en"})
print(json.dumps(out))
