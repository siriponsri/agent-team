from fleet import *
if __name__=='__main__':
    services=registry(load(private(sys.argv[1])))
    ids=[process(s)[0] for s in services if s['mode']!='managed']
    require(len(set(ids))==len(ids),'ambiguous workload')
    print(json.dumps(ids))
